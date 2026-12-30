//! Standalone worker ABI. The native binary stores actual surfaces and trims.
use solidcore_kernel::{
    boolean::api_brep::boolean_difference,
    geom::attribute::{AttributeStore, ObjectKey},
    mass::integrator::properties::{brep_volume, PropertyAttributes},
    primitive::api_primitives::{create_box, create_cylinder},
    surface::surface::SurfaceKind,
    topology::{
        api_files::{read_brep_from_file, write_brep_to_file},
        brep::{is_outward_solid, p1, p10::TopologyEnv},
        brep_data_write::FromBrepEnv,
        face, integrity,
        loopuse::notify_ref,
        topology::NotifyRecords,
        vertex,
    },
    Brep, Kernel, Point3, Result,
};

fn encode(k: &Kernel, body: &Brep) -> Result<Vec<u8>> {
    let env = FromBrepEnv {
        attributes: body.attribute_store(),
        records: &NotifyRecords::new(),
        key_of: &notify_ref,
        curve_key: &|_| ObjectKey(0),
        uv_curve_key: &|_| ObjectKey(0),
        surface_key: &|_| ObjectKey(0),
    };
    write_brep_to_file(k, Some(body), &env, false)
}

fn decode(k: &mut Kernel, bytes: Vec<u8>) -> Result<Brep> {
    let mut env = TopologyEnv {
        attributes: &mut AttributeStore::default(),
        all_attributes: &[],
        records: &mut NotifyRecords::new(),
        key_of: &notify_ref,
        next_key: 1 << 50,
    };
    let mut body = read_brep_from_file(k, Some(bytes), false, false, &mut env)?;
    // The file reader restores use links, not the Rust port's derived caches.
    body.refresh_cached_topology();
    Ok(body)
}

fn check_solid(k: &mut Kernel, b: &mut Brep) -> Result<f64> {
    integrity::check(b)?;
    assert!(is_outward_solid(k, b)?);
    assert_eq!(p1::regions(b, None)?.len(), 2);
    assert_eq!(p1::shells(k, b, None)?.len(), 2);
    let attrs = PropertyAttributes {
        store: &AttributeStore::new(),
        key_of: &|_| ObjectKey(0),
    };
    brep_volume(k, b, 1e-9, &attrs)
}

struct Cut {
    size: [f64; 3],
    top: f64,
    bore: [f64; 4],
}

// The only non-corner vertices on these solids are the two seam ends.
fn check_vertices(b: &Brep, cut: &Cut) -> Result<()> {
    let [length, width, height] = cut.size;
    let [x, y, radius, depth] = cut.bore;
    let t = cut.top;
    let mut points = vec![[x + radius, y, t], [x + radius, y, t - depth]];
    for side in [0., width] {
        points.extend([
            [0., side, 0.],
            [length, side, 0.],
            [0., side, height],
            [length, side, t],
        ]);
        if t != height {
            points.extend([[t, side, height], [t, side, t]]);
        }
    }
    for v in p1::vertices(b, None)? {
        let p = vertex::point(b, v)?;
        let i = points
            .iter()
            .position(|q| {
                (p.x - q[0]).abs() <= 1e-5
                    && (p.y - q[1]).abs() <= 1e-5
                    && (p.z - q[2]).abs() <= 1e-5
            })
            .expect("unexpected vertex");
        points.swap_remove(i);
    }
    assert!(points.is_empty());
    Ok(())
}

fn validate(k: &mut Kernel, b: &mut Brep, cut: &Cut) -> Result<()> {
    let [x, y, radius, depth] = cut.bore;
    let [length, width, height] = cut.size;
    let t = cut.top;
    let volume = check_solid(k, b)?;
    check_vertices(b, cut)?;
    let faces = p1::faces(b, None)?;
    let blank_faces = if height == t { 6 } else { 8 };
    assert_eq!(faces.len(), blank_faces + if t == depth { 1 } else { 2 });
    let mut cylinders = 0;
    for f in faces {
        match face::surface(b, f)?.expect("missing surface").kind() {
            SurfaceKind::Plane(_) => (),
            SurfaceKind::Cone(c) if c.is_cylinder() => {
                cylinders += 1;
                let p = c.rev.position.origin();
                let a = c.rev.position.z_axis();
                for delta in [
                    p.x - x,
                    p.y - y,
                    a.x,
                    a.y,
                    a.z - 1.0,
                    c.radius(0.0) - radius,
                ] {
                    assert!(delta.abs() <= 1e-5);
                }
                let mut z = vec![];
                for v in face::p4::vertices(b, f, None, false, None)? {
                    z.push(vertex::point(b, v)?.z);
                }
                z.sort_by(f64::total_cmp);
                assert_eq!(z.len(), 2);
                assert!((z[0] - (t - depth)).abs() <= 1e-5 && (z[1] - t).abs() <= 1e-5);
            }
            _ => panic!("unexpected surface"),
        }
    }
    assert_eq!(cylinders, 1);
    let expected =
        t * width * (length + height - t) - std::f64::consts::PI * radius * radius * depth;
    assert!((volume - expected).abs() <= 0.001);
    Ok(())
}

fn drill(k: &mut Kernel, blank: Brep, cut: Cut) -> Result<Vec<u8>> {
    let [x, y, radius, depth] = cut.bore;
    let t = cut.top;
    let bottom = if t == depth { -1.0 } else { t - depth };
    let tool = create_cylinder(k, Point3::new(x, y, bottom), radius, t - bottom + 1.0)?;
    let mut body = boolean_difference(k, blank, tool)?;
    validate(k, &mut body, &cut)?;
    let bytes = encode(k, &body)?;
    let reader = &mut Kernel::default();
    let mut restored = decode(reader, bytes.clone())?;
    validate(reader, &mut restored, &cut)?;
    Ok(bytes)
}

fn build(params: [f64; 8]) -> Result<Vec<u8>> {
    let [length, width, height, t, x, y, radius, depth] = params;
    let k = &mut Kernel::default();
    let block = create_box(k, Point3::new(0.0, 0.0, 0.0), length, width, height)?;
    let notch = create_box(k, Point3::new(t, -1.0, t), length, width + 2.0, height)?;
    let blank = boolean_difference(k, block, notch)?;
    drill(
        k,
        blank,
        Cut {
            size: [length, width, height],
            top: t,
            bore: [x, y, radius, depth],
        },
    )
}

// Refusal codes occupy the low word only; all successes have a nonzero length.
enum Refusal {
    Missing = 1,
    Ambiguous = 2,
    Unsupported = 3,
    Invalid = 4,
}

fn stock_bounds(body: &Brep) -> Result<[f64; 3]> {
    let mut size = [0.0_f64; 3];
    for v in p1::vertices(body, None)? {
        let p = vertex::point(body, v)?;
        for (extent, component) in size.iter_mut().zip([p.x, p.y, p.z]) {
            *extent = extent.max(component);
        }
    }
    Ok(size)
}

fn boundary_planes(body: &Brep, size: [f64; 3]) -> Result<[usize; 6]> {
    let mut sides = [0; 6];
    for f in p1::faces(body, None)? {
        let Some(SurfaceKind::Plane(plane)) = face::surface(body, f)?.map(|s| s.kind()) else {
            continue;
        };
        let p = plane.position().origin();
        let n = plane.position().z_axis();
        for (axis, (normal, origin)) in [(n.x, p.x), (n.y, p.y), (n.z, p.z)].into_iter().enumerate()
        {
            if normal.abs() == 1.0 && (origin == 0.0 || origin == size[axis]) {
                sides[2 * axis + usize::from(origin != 0.0)] += 1;
            }
        }
    }
    Ok(sides)
}

fn fits(size: [f64; 3], bore: [f64; 4]) -> bool {
    let [length, width, top] = size;
    let [x, y, radius, depth] = bore;
    x.min(length - x).min(y).min(width - y) - radius >= 0.001
        && (depth == top || top - depth >= 0.001)
}

fn stock_cut(bytes: Vec<u8>, bore: [f64; 4]) -> Result<std::result::Result<Vec<u8>, Refusal>> {
    let k = &mut Kernel::default();
    let mut body = decode(k, bytes)?;
    let volume = check_solid(k, &mut body)?;
    let size = stock_bounds(&body)?;
    let [length, width, top] = size;
    let sides = boundary_planes(&body, size)?;
    match sides[5] {
        0 => return Ok(Err(Refusal::Missing)),
        1 => (),
        _ => return Ok(Err(Refusal::Ambiguous)),
    }
    let expected = length * width * top;
    if sides != [1; 6]
        || p1::faces(&body, None)?.len() != 6
        || p1::vertices(&body, None)?.len() != 8
        || !size.iter().all(|s| (0.01..=1000.).contains(s))
        || !((volume - expected).abs() <= expected * 1e-10)
    {
        return Ok(Err(Refusal::Unsupported));
    }
    if !fits(size, bore) {
        return Ok(Err(Refusal::Invalid));
    }
    drill(k, body, Cut { size, top, bore }).map(Ok)
}

#[cfg(target_arch = "wasm32")]
#[no_mangle]
pub extern "C" fn bracket(
    length: f64,
    width: f64,
    height: f64,
    thickness: f64,
    x: f64,
    y: f64,
    radius: f64,
    depth: f64,
) -> u64 {
    reply(build([length, width, height, thickness, x, y, radius, depth]).expect("bracket"))
}

#[cfg(target_arch = "wasm32")]
fn reply(bytes: Vec<u8>) -> u64 {
    // The worker copies the result once, then discards the entire instance.
    let output = bytes.leak();
    ((output.len() as u64) << 32) | output.as_ptr() as u64
}

#[cfg(target_arch = "wasm32")]
thread_local! { static INPUT: std::cell::RefCell<Vec<u8>> = const { std::cell::RefCell::new(Vec::new()) }; }

#[cfg(target_arch = "wasm32")]
#[no_mangle]
pub extern "C" fn reserve(size: usize) -> *mut u8 {
    assert!(size > 0 && size <= 262144);
    INPUT.with_borrow_mut(|bytes| {
        bytes.resize(size, 0);
        bytes.as_mut_ptr()
    })
}

#[cfg(target_arch = "wasm32")]
#[no_mangle]
pub extern "C" fn holes(x: f64, y: f64, radius: f64, depth: f64) -> u64 {
    let source = INPUT.take();
    match stock_cut(source, [x, y, radius, depth]).expect("stock") {
        Ok(bytes) => reply(bytes),
        Err(reason) => reason as u64,
    }
}

#[cfg(not(target_arch = "wasm32"))]
fn main() {
    for (length, depth) in [(40., 4.), (40., 2.), (48., 4.), (48., 2.)] {
        let radius = if length == 40. { 3. } else { 4. };
        let p = [length, 24., 20., 4., length - 12., 12., radius, depth];
        let bytes = build(p).unwrap();
        assert!(bytes == build(p).unwrap());
        record(&format!("bracket-{length}-{depth}"), bytes).unwrap();
    }
    let k = &mut Kernel::default();
    let stock = create_box(k, Point3::new(0., 0., 0.), 40., 24., 20.).unwrap();
    let bytes = encode(k, &stock).unwrap();
    std::fs::write("stock.bin", &bytes).unwrap();
    for (name, bore) in [("hole", [28., 12., 3., 4.]), ("edited", [24., 12., 4., 2.])] {
        let hole = stock_cut(bytes.clone(), bore)
            .unwrap()
            .ok()
            .expect("stock/top");
        record(name, hole).unwrap();
    }
    let channel = create_box(k, Point3::new(18., -1., 16.), 4., 26., 5.).unwrap();
    let split = boolean_difference(k, stock, channel).unwrap();
    let ambiguous = encode(k, &split).unwrap();
    assert!(matches!(
        stock_cut(ambiguous.clone(), [28., 12., 3., 4.]),
        Ok(Err(Refusal::Ambiguous))
    ));
    std::fs::write("ambiguous.bin", ambiguous).unwrap();
}

// Read measurements back from the same binary whose digest must match the
// browser receipt. Do not use the recipe or the cutter as the observation.
#[cfg(not(target_arch = "wasm32"))]
fn record(name: &str, bytes: Vec<u8>) -> Result<()> {
    std::fs::write(format!("{name}.bin"), &bytes).unwrap();
    let k = &mut Kernel::default();
    let mut body = decode(k, bytes)?;
    let volume = check_solid(k, &mut body)?;
    let faces = p1::faces(&body, None)?;
    let [length, width, height] = stock_bounds(&body)?;
    let mut bores = vec![];
    for &f in &faces {
        if let Some(SurfaceKind::Cone(c)) = face::surface(&body, f)?.map(|s| s.kind()) {
            assert!(c.is_cylinder());
            let origin = c.rev.position.origin();
            let mut z = vec![];
            for v in face::p4::vertices(&body, f, None, false, None)? {
                z.push(vertex::point(&body, v)?.z);
            }
            z.sort_by(f64::total_cmp);
            assert_eq!(z.len(), 2);
            bores.push((origin.x, origin.y, c.radius(0.), z[0], z[1]));
        }
    }
    assert_eq!(bores.len(), 1);
    let (x, y, radius, floor, top) = bores[0];
    let result = format!(
        r#"{{"volumeMm3":{volume},"faces":{},"length":{length},"width":{width},"height":{height},"x":{x},"y":{y},"radius":{radius},"floor":{floor},"depth":{}}}"#,
        faces.len(),
        top - floor
    );
    std::fs::write(format!("{name}.json"), result).unwrap();
    Ok(())
}
