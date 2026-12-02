import { BufferGeometry, DoubleSide, Float32BufferAttribute, Group, Mesh, MeshBasicMaterial, RingGeometry, Shape, ShapeGeometry, Vector3 } from 'three'

const turn = Math.PI * 2
// A fan without tachometer or nominal RPM uses a readable visual rate.
const illustrativeTurnsPerSecond = 2

export function cadFanAnchors(carriage) {
  // The four [10138] assemblies in the shipped STEP-derived carriage. The
  // points are in mm at the front shaft face. Normals point out of that face.
  return [
    { id: 'left', fan: 'hotend_cooling', firstTriangle: 7388, position: [-166.8395, 373.4291, -472.258], axis: [-1, 0, 0] },
    { id: 'right', fan: 'hotend_cooling', firstTriangle: 14180, position: [-166.8395, 373.4291, -416.9568], axis: [-1, 0, 0] },
    { id: 'left', fan: 'part_cooling', firstTriangle: 9660, position: [-140.4095, 376.2839, -510.045], axis: [0, 0.5, -Math.sqrt(3) / 2] },
    { id: 'right', fan: 'part_cooling', firstTriangle: 16452, position: [-140.3395, 376.2839, -379.1697], axis: [0, 0.5, Math.sqrt(3) / 2] },
  ].map(({ position, axis, ...fan }) => ({
    ...fan, object: carriage, local: new Vector3(...position).multiplyScalar(0.001), normal: new Vector3(...axis),
  }))
}

export function createFanRotations(anchors) {
  const group = new Group()
  group.name = 'Fan rotation indicators'
  group.visible = false
  const radius = 7, halfWidth = 0.7, headWidth = 2.8, end = 2
  const shape = new Shape()
  shape.absarc(0, 0, radius - halfWidth, 0, end, false)
  shape.lineTo((radius - headWidth) * Math.cos(end), (radius - headWidth) * Math.sin(end))
  shape.lineTo(radius * Math.cos(end + 0.4), radius * Math.sin(end + 0.4))
  shape.lineTo((radius + headWidth) * Math.cos(end), (radius + headWidth) * Math.sin(end))
  shape.lineTo((radius + halfWidth) * Math.cos(end), (radius + halfWidth) * Math.sin(end))
  shape.absarc(0, 0, radius + halfWidth, end, 0, true)
  shape.closePath()
  const geometry = new ShapeGeometry(shape)
  const material = new MeshBasicMaterial({
    color: '#38bdf8', transparent: true, opacity: 0.9, depthWrite: false, side: DoubleSide,
  })
  const forward = new Vector3(0, 0, 1)
  const normal = new Vector3()
  let previousTime = null
  const markers = anchors.map((anchor) => {
    const mount = new Group()
    mount.name = `${anchor.id} ${anchor.fan} rotation`
    mount.visible = false
    const rotor = new Group()
    for (const angle of [0, Math.PI]) {
      const arrow = new Mesh(geometry, material)
      arrow.rotation.z = angle
      arrow.raycast = () => {}
      rotor.add(arrow)
    }
    mount.add(rotor)
    group.add(mount)
    return { anchor, mount, rotor, rate: 0 }
  })

  function place(readings, elapsed, fileTime) {
    let active = false
    for (const marker of markers) {
      const { anchor, mount, rotor } = marker
      const state = readings.find(({ id }) => id === anchor.fan)
      mount.visible = state?.running === true
      if (!mount.visible) {
        marker.rate = 0
        continue
      }
      active = true
      anchor.object.localToWorld(mount.position.copy(anchor.local))
      mount.quaternion.setFromUnitVectors(forward, normal.copy(anchor.normal).transformDirection(anchor.object.matrixWorld))
      // Integrate the original indicator speed. Multiplying the entire tab
      // uptime by the latest PWM made an arrow jump on every speed change.
      rotor.rotation.z = fileTime === null ? (rotor.rotation.z + elapsed * marker.rate) % turn
        : (fileTime + 5 * state.dutySeconds) % turn
      marker.rate = 1 + (state.speed ?? 0) * 5
    }
    group.visible = active
  }

  function resetClock() { previousTime = null }
  function update(readings, seconds, timeScale = 1) {
    const elapsed = seconds === null || previousTime === null ? 0 : Math.max(0, seconds - previousTime)
    previousTime = seconds
    place(readings, elapsed * timeScale, null)
  }
  function seek(readings, seconds) {
    resetClock()
    place(readings, 0, seconds)
  }
  return { group, update, seek, resetClock }
}

// Each identically triangulated fan is fused into the dark hardware. These
// local triangle intervals are the hub sides/caps and the original impeller
// blades. The guard, struts, bearings, screw bosses and housing stay fixed.
const hubRanges = [[248, 296], [512, 556]]
const impellerRanges = [...hubRanges, [1744, 2196]]
const hubVertexCount = hubRanges.reduce((total, [start, end]) => total + (end - start) * 3, 0)

// Average the original blade silhouette around the shaft. For each radius,
// opacity is the fraction of a revolution occupied by a blade. Intersect the
// CAD triangles once at load, and share the resulting mesh across all four fans.
function sweptBladeGeometry(rotor) {
  const vertices = rotor.mount.geometry.getAttribute('position')
  const sideways = new Vector3(0, 1, 0).cross(rotor.normal).normalize()
  const upwards = rotor.normal.clone().cross(sideways)
  const point = new Vector3()
  const projected = []
  let hubRadius = 0, tipRadius = 0
  for (let i = 0; i < vertices.count; i++) {
    point.fromBufferAttribute(vertices, i)
    const x = point.dot(sideways), y = point.dot(upwards)
    const radius = Math.hypot(x, y)
    if (i < hubVertexCount) hubRadius = Math.max(hubRadius, radius)
    else {
      tipRadius = Math.max(tipRadius, radius)
      projected.push([x, y, point.dot(rotor.normal)])
    }
  }
  const sectors = 64, radialBands = 8, samples = 120
  const geometry = new RingGeometry(hubRadius, tipRadius, sectors, radialBands)
  const positions = geometry.getAttribute('position')
  const colors = []
  for (let band = 0; band <= radialBands; band++) {
    // Sample just inside the rim. The faceted CAD touches its exact tip radius
    // at individual vertices, even though the adjacent blade has finite width.
    const fraction = Math.max(0.02, Math.min(0.98, band / radialBands))
    const radius = hubRadius + (tipRadius - hubRadius) * fraction
    let covered = 0, depthSum = 0
    for (let sample = 0; sample < samples; sample++) {
      const angle = turn * (sample + 0.5) / samples
      const x = radius * Math.cos(angle), y = radius * Math.sin(angle)
      let front = -Infinity, back = Infinity
      for (let i = 0; i < projected.length; i += 3) {
        const a = projected[i], b = projected[i + 1], c = projected[i + 2]
        const bx = b[0] - a[0], by = b[1] - a[1], cx = c[0] - a[0], cy = c[1] - a[1]
        const area = bx * cy - by * cx
        if (Math.abs(area) < 1e-14) continue
        const dx = x - a[0], dy = y - a[1]
        const u = (dx * cy - dy * cx) / area, v = (bx * dy - by * dx) / area
        if (u < 0 || v < 0 || u + v > 1) continue
        const depth = a[2] + (b[2] - a[2]) * u + (c[2] - a[2]) * v
        front = Math.max(front, depth)
        back = Math.min(back, depth)
      }
      if (Number.isFinite(front)) {
        covered++
        depthSum += (front + back) / 2
      }
    }
    for (let sector = 0; sector <= sectors; sector++) {
      positions.setZ(band * (sectors + 1) + sector, covered ? depthSum / covered : 0)
      colors.push(1, 1, 1, covered / samples)
    }
  }
  geometry.setAttribute('color', new Float32BufferAttribute(colors, 4))
  return geometry
}

function attachExposure(rotors, hardware) {
  const swept = sweptBladeGeometry(rotors[0])
  for (const rotor of rotors) {
    const { mount } = rotor
    const material = hardware.material.clone()
    material.transparent = true
    material.depthWrite = false
    material.forceSinglePass = true
    const blades = new BufferGeometry()
    blades.setAttribute('position', mount.geometry.getAttribute('position'))
    blades.setAttribute('normal', mount.geometry.getAttribute('normal'))
    blades.setDrawRange(hubVertexCount, blades.getAttribute('position').count - hubVertexCount)
    rotor.fadingBlades = new Mesh(blades, material)
    rotor.fadingBlades.visible = false
    rotor.fadingBlades.raycast = () => {}
    mount.add(rotor.fadingBlades)

    const exposureMaterial = material.clone()
    exposureMaterial.vertexColors = true
    rotor.exposure = new Mesh(swept, exposureMaterial)
    rotor.exposure.name = `${rotor.id} ${rotor.fan} blade exposure`
    rotor.exposure.quaternion.setFromUnitVectors(new Vector3(0, 0, 1), rotor.normal)
    rotor.exposure.position.copy(mount.position)
    rotor.exposure.visible = false
    rotor.exposure.raycast = () => {}
    hardware.add(rotor.exposure)
    rotor.blur = 0
  }
}

function setExposure(rotor, turnsPerSecond) {
  // At 60 Hz the five repeated blades sweep one blade spacing per frame at
  // 720 RPM. Fade to their rotational mean before sampling shows a false
  // direction; the solid hub and physical shaft phase remain present throughout.
  const bladeSpacings = Math.abs(turnsPerSecond) * 5 / 60
  const fraction = Math.max(0, Math.min(1, (bladeSpacings - 0.25) / 0.75))
  const blur = fraction * fraction * (3 - 2 * fraction)
  if (blur === rotor.blur) return
  rotor.blur = blur
  rotor.mount.geometry.setDrawRange(0, blur > 0 ? hubVertexCount : Infinity)
  rotor.fadingBlades.visible = blur > 0 && blur < 1
  rotor.fadingBlades.material.opacity = 1 - blur
  rotor.exposure.visible = blur > 0
  rotor.exposure.material.opacity = blur
}

function splitRotors(carriage) {
  const hardware = carriage?.children.find(node =>
    (node.userData.name ?? node.name).replaceAll(' ', '').toLowerCase() === 'darkhardware')
  const geometry = hardware?.geometry
  const position = geometry?.getAttribute('position'), normal = geometry?.getAttribute('normal')
  const index = geometry?.index
  if (index?.count !== 56172 || position?.count !== 19866 || normal?.count !== position.count) return []
  const removed = new Uint8Array(index.count)
  const point = new Vector3()
  const rotors = []
  for (const anchor of cadFanAnchors(carriage)) {
    const vertices = [], normals = []
    for (const [start, end] of impellerRanges) {
      for (let i = (anchor.firstTriangle + start) * 3; i < (anchor.firstTriangle + end) * 3; i++) {
        const v = index.getX(i)
        point.fromBufferAttribute(position, v).sub(anchor.local)
        const depth = point.dot(anchor.normal)
        // Do not cut an unrelated re-export that happens to share the counts.
        if (depth > -0.001 || depth < -0.010 || point.lengthSq() - depth * depth > 0.014 ** 2) {
          for (const rotor of rotors) rotor.mount.geometry.dispose()
          return []
        }
        vertices.push(point.x, point.y, point.z)
        normals.push(normal.getX(v), normal.getY(v), normal.getZ(v))
        removed[i] = 1
      }
    }
    const rotorGeometry = new BufferGeometry()
    rotorGeometry.setAttribute('position', new Float32BufferAttribute(vertices, 3))
    rotorGeometry.setAttribute('normal', new Float32BufferAttribute(normals, 3))
    const mount = new Mesh(rotorGeometry, hardware.material)
    mount.position.copy(anchor.local)
    mount.name = `${anchor.id} ${anchor.fan} impeller`
    rotors.push({ ...anchor, mount, angle: 0 })
  }
  geometry.setIndex([...index.array.filter((_, i) => !removed[i])])
  for (const { mount } of rotors) hardware.add(mount)
  attachExposure(rotors, hardware)
  return rotors
}

export function createCadFans(carriage) {
  const rotors = splitRotors(carriage)
  let previousTime = null
  function stop() {
    previousTime = null
    for (const rotor of rotors) setExposure(rotor, 0)
  }
  function update(readings, seconds) {
    const elapsed = previousTime === null ? 0 : Math.max(0, seconds - previousTime)
    previousTime = seconds
    for (const rotor of rotors) {
      const reading = readings.find(({ id }) => id === rotor.fan)
      if (!reading?.running) {
        setExposure(rotor, 0)
        continue
      }
      const rpm = reading.rpm ?? reading.estimatedRpm
      const turnsPerSecond = Number.isFinite(rpm) ? rpm / 60 : reading.speed * illustrativeTurnsPerSecond
      rotor.angle = (rotor.angle + turn * turnsPerSecond * elapsed) % turn
      rotor.mount.quaternion.setFromAxisAngle(rotor.normal, rotor.angle)
      setExposure(rotor, turnsPerSecond)
    }
  }
  function setPlayback(partDutySeconds, partRatedRpm, hotendDutySeconds = 0, hotendRatedRpm = null,
    partSpeed = 0, hotendSpeed = 0, playbackRate = 1) {
    previousTime = null
    for (const rotor of rotors) {
      const parts = rotor.fan === 'part_cooling'
      const dutySeconds = parts ? partDutySeconds : hotendDutySeconds
      const ratedRpm = parts ? partRatedRpm : hotendRatedRpm
      const turnsPerSecond = Number.isFinite(ratedRpm) && ratedRpm > 0 ? ratedRpm / 60 : illustrativeTurnsPerSecond
      rotor.angle = (turn * turnsPerSecond * dutySeconds) % turn
      rotor.mount.quaternion.setFromAxisAngle(rotor.normal, rotor.angle)
      setExposure(rotor, turnsPerSecond * (parts ? partSpeed : hotendSpeed) * playbackRate)
    }
  }
  return { rotors, update, setPlayback, stop }
}
