//! One fixed measurement batch. No model data or program text comes from the caller.
use solidcore_kernel::{
    boolean::api_brep::boolean_difference,
    geom::attribute::{AttributeStore, ObjectKey},
    mass::integrator::properties::{brep_volume, PropertyAttributes},
    primitive::api_primitives::{create_box, create_cylinder},
    surface::surface::SurfaceKind,
    topology::{
        brep::{
            is_outward_solid, p1,
            p3::brep_copy,
            validation::{check_brep, CheckLevel},
        },
        face, integrity, vertex,
    },
    Brep, Kernel, Point3, Result,
};

fn measure(k: &mut Kernel, b: &mut Brep) -> Result<String> {
    integrity::check(b)?;
    assert!(is_outward_solid(k, b)?);
    // One finite region and its exterior. Each has its own oriented shell.
    assert_eq!(p1::regions(b, None)?.len(), 2);
    let check = check_brep(k, b, CheckLevel::Level2)?;
    assert!(check.is_valid(), "{:?}", check.lines());
    let attrs = PropertyAttributes {
        store: &AttributeStore::new(),
        key_of: &|_| ObjectKey(0),
    };
    let volume = brep_volume(k, b, 1e-9, &attrs)?;
    let shells = p1::shells(k, b, None)?.len();
    let faces = p1::faces(b, None)?;
    let mut cylinders = vec![];
    for &f in &faces {
        let surface = face::p2::surface(b, f)?.expect("missing surface");
        match surface.kind() {
            SurfaceKind::Plane(_) => (),
            SurfaceKind::Cone(c) if c.is_cylinder() => {
                let origin = c.rev.position.origin();
                let axis = c.rev.position.z_axis();
                let mut z = vec![];
                for v in face::p4::vertices(b, f, None, false, None)? {
                    z.push(vertex::point(b, v)?.z);
                }
                cylinders.push(format!(
                    r#"{{"center":[{},{}],"axis":[{},{},{}],"radius":{},"z":{:?}}}"#,
                    origin.x,
                    origin.y,
                    axis.x,
                    axis.y,
                    axis.z,
                    c.radius(0.0),
                    z
                ));
            }
            _ => panic!("non-analytic face"),
        }
    }
    let mut points = vec![];
    for v in p1::vertices(b, None)? {
        let p = vertex::point(b, v)?;
        points.push([p.x, p.y, p.z]);
    }
    Ok(format!(
        r#"{{"volume":{volume:.9},"shells":{shells},"faces":{},"vertices":{points:?},"cylinders":[{}]}}"#,
        faces.len(),
        cylinders.join(",")
    ))
}

fn bracket(
    k: &mut Kernel,
    stock: &Brep,
    length: f64,
    radius: f64,
    depth: f64,
) -> Result<Option<Brep>> {
    if !(0.0 < depth && depth <= 4.0 && radius > 0.0 && radius < 12.0) {
        return Ok(None);
    }
    let block = brep_copy(k, stock)?;
    let notch = create_box(k, Point3::new(4.0, -1.0, 4.0), length, 26.0, 20.0)?;
    let legs = boolean_difference(k, block, notch)?;
    let bottom = if depth == 4.0 { -1.0 } else { 4.0 - depth };
    let tool = create_cylinder(
        k,
        Point3::new(length - 12.0, 12.0, bottom),
        radius,
        5.0 - bottom,
    )?;
    boolean_difference(k, legs, tool).map(Some)
}

fn enclosure(k: &mut Kernel, stock: &Brep, length: f64, wall: f64) -> Result<Option<Brep>> {
    if !(wall > 0.0 && 2.0 * wall < 24.0) {
        return Ok(None);
    }
    let block = brep_copy(k, stock)?;
    let cavity = create_box(
        k,
        Point3::new(wall, wall, wall),
        length - 2.0 * wall,
        24.0 - 2.0 * wall,
        20.0,
    )?;
    boolean_difference(k, block, cavity).map(Some)
}

fn run() -> Result<String> {
    let mut k = Kernel::default();
    let mut rows = vec![];
    for (length, radius, wall) in [(40.0, 3.0, 2.0), (48.0, 4.0, 3.0)] {
        assert!(create_box(&mut k, Point3::new(0.0, 0.0, 0.0), length, 0.0, 20.0).is_err());
        let mut stock = create_box(&mut k, Point3::new(0.0, 0.0, 0.0), length, 24.0, 20.0)?;
        let before = measure(&mut k, &mut stock)?;
        assert!(enclosure(&mut k, &stock, length, 12.0)?.is_none());
        for (r, depth) in [(12.0, 4.0), (radius, 0.0), (radius, 5.0)] {
            assert!(bracket(&mut k, &stock, length, r, depth)?.is_none());
        }
        let mut through = bracket(&mut k, &stock, length, radius, 4.0)?.expect("through");
        let mut blind = bracket(&mut k, &stock, length, radius, 2.0)?.expect("blind");
        let mut enclosure = enclosure(&mut k, &stock, length, wall)?.expect("enclosure");
        assert_eq!(measure(&mut k, &mut stock)?, before);
        rows.push(format!(
            r#"{{"stock":{before},"through":{},"blind":{},"enclosure":{}}}"#,
            measure(&mut k, &mut through)?,
            measure(&mut k, &mut blind)?,
            measure(&mut k, &mut enclosure)?
        ));
    }
    Ok(format!("[{}]", rows.join(",")))
}

#[cfg(not(target_arch = "wasm32"))]
fn main() {
    println!("{}", run().expect("Solidcore reference"));
}

#[cfg(target_arch = "wasm32")]
#[no_mangle]
pub extern "C" fn probe() -> u64 {
    // The worker reads this one complete result, then discards the instance.
    let bytes = run().expect("Solidcore reference").into_bytes().leak();
    ((bytes.len() as u64) << 32) | bytes.as_ptr() as u64
}
