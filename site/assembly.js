import meshes from './model/meshes.json' with { type: 'json' };

// The GLB is a library. Its node names and CAD face order belong to the
// export, never to the live board. Keep only one prototype per footprint.
export async function loadAssembly(T) {
  const gltf = await new T.GLTFLoader().loadAsync('model/Bench-01.glb');
  const prototypes = new Map();
  for (const [footprint, spec] of Object.entries(meshes.footprints)) {
    const part = gltf.scene.getObjectByName(spec.node);
    if (!part) throw Error('Missing mesh for ' + footprint);
    for (const group of part.children) batchFaces(T, group, spec);
    prototypes.set(footprint, part);
  }
  return () => {
    const model = new T.Group();
    model.scale.setScalar(1000);
    model.instantiate = (footprint, ref) => {
      const source = prototypes.get(footprint);
      if (!source) return;
      const copy = source.clone();
      copy.name = ref;
      copy.userData.footprint = footprint;
      copy.traverse((m) => {
        if (m.userData.channel || m.userData.plunger) m.material = m.material.clone();
      });
      model.add(copy);
    };
    return model;
  };
}

// Open Cascade emits one primitive per face. Merge static faces by
// material, keeping moving and emissive faces independently addressable.
function batchFaces(T, group, spec) {
  const batches = new Map();
  const faces = group.children.filter((f) => f.isMesh);
  if (spec.faceCount && faces.length !== spec.faceCount)
    throw Error('Update mesh metadata for ' + spec.node);
  for (const [index, face] of faces.entries()) {
    const moving = spec.plungerFaces?.includes(index);
    const channel = spec.lensFaces?.includes(index) ? spec.channel : null;
    const key = [face.material.uuid, moving, channel].join('/');
    if (!batches.has(key)) batches.set(key, { base: face.material, moving, channel, geometry: [] });
    batches.get(key).geometry.push(face.geometry);
    group.remove(face);
  }
  for (const { base, moving, channel, geometry } of batches.values()) {
    const mat = base.clone();
    mat.metalness = 0.16;
    mat.roughness = 0.55;
    const mesh = new T.Mesh(geometry.length === 1 ? geometry[0] : T.mergeGeometries(geometry), mat);
    mesh.castShadow = mesh.receiveShadow = true;
    if (channel) {
      mat.color.set(0xb8570b);
      mat.roughness = 0.25;
      mesh.userData = { channel, lit: 0xffbd19 };
    } else if (moving) {
      mesh.userData.plunger = true;
      mat.color.set(0xff7828);
    } else if (Object.hasOwn(meshes.materials, base.name))
      mat.color.set(meshes.materials[base.name]);
    group.add(mesh);
  }
}
