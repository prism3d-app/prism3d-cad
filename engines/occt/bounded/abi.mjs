const key = ({ module, name, kind }) => `${module}.${name}:${kind}`;

export function importKeys(compiled) {
  return WebAssembly.Module.imports(compiled).map(key).sort();
}

export function approvedKeys({ forwarded, restricted, denied }) {
  return [...forwarded, ...restricted, ...denied].sort();
}

const constructorName = new TextEncoder().encode("Uint8Array\0");

export function restrictedImport(name, invoke, guestMemory) {
  switch (name) {
    case "wasi_snapshot_preview1.environ_sizes_get:function":
      return (count, size) => {
        const words = new DataView(guestMemory().buffer);
        words.setUint32(count >>> 0, 0, true);
        words.setUint32(size >>> 0, 0, true);
        return 0;
      };
    case "wasi_snapshot_preview1.environ_get:function":
      return () => 0; // There are no host environment strings to copy.
    case "env._emval_get_global:function":
      return pointer => {
        if (!pointer) throw Error("OpenCascade cannot access the worker global");
        const name = new Uint8Array(guestMemory().buffer, pointer >>> 0, constructorName.length);
        if (!name.every((byte, i) => byte === constructorName[i])) throw Error("Unexpected OpenCascade global lookup");
        // The locked glue has no code that registers aliases for this address.
        return invoke(pointer);
      };
    default:
      throw Error(`Missing OpenCascade import restriction: ${name}`);
  }
}

function binding(name, invoke, policy, guestMemory) {
  if (policy.restricted.includes(name)) return restrictedImport(name, invoke, guestMemory);
  if (policy.forwarded.includes(name)) return invoke;
  return () => {
    console.error(`Denied OpenCascade import: ${name}`);
    throw Error(`Denied OpenCascade import: ${name}`);
  };
}

/** Only expose the exact functions declared by the attested module. */
export function selectedImports(compiled, offered, policy, guestMemory) {
  const imports = WebAssembly.Module.imports(compiled);
  if (JSON.stringify(importKeys(compiled)) !== JSON.stringify(approvedKeys(policy))) {
    throw Error("Unexpected OpenCascade ABI imports");
  }
  const granted = Object.create(null);
  for (const item of imports) {
    const { module, name, kind } = item;
    const group = offered[module];
    if (kind !== "function" || !group || !Object.hasOwn(group, name) || typeof group[name] !== "function") {
      throw Error(`Missing audited OpenCascade import: ${module}.${name}`);
    }
    (granted[module] ??= Object.create(null))[name] = binding(key(item), group[name], policy, guestMemory);
  }
  return granted;
}
