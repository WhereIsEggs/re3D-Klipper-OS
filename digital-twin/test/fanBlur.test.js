import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { Vector3 } from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { createCadFans } from '../src/lib/fanRotations.js'

async function loadFans() {
  const bytes = await readFile(new URL('../public/cad/gigabot-4-regular.glb', import.meta.url))
  const glb = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)
  const { scene } = await new GLTFLoader().parseAsync(glb, '')
  return createCadFans(scene.getObjectByName('Carriage'))
}

test('fast fans expose the rotational mean of the original blades while stopped and slow fans retain their CAD', async () => {
  const fans = await loadFans()
  assert.equal(fans.rotors.length, 4)
  const [hotend, , part] = fans.rotors
  const sweep = hotend.exposure.geometry
  const positions = sweep.getAttribute('position'), colors = sweep.getAttribute('color')
  const radii = [], coverage = []
  for (let vertex = 0; vertex < positions.count; vertex++) {
    radii.push(Math.hypot(positions.getX(vertex), positions.getY(vertex)))
    coverage.push(colors.getW(vertex))
    assert.ok(positions.getZ(vertex) < -0.001 && positions.getZ(vertex) > -0.010)
  }
  assert.ok(Math.abs(Math.min(...radii) - 0.007916) < 0.00001)
  assert.ok(Math.abs(Math.max(...radii) - 0.013719) < 0.00001)
  assert.ok(coverage.every(alpha => alpha > 0.4 && alpha < 0.7))
  assert.ok(Math.max(...coverage) - Math.min(...coverage) > 0.03)
  for (const rotor of fans.rotors) {
    assert.equal(rotor.exposure.geometry, sweep)
    assert.ok(rotor.exposure.position.distanceTo(rotor.mount.position) < 1e-10)
    assert.ok(new Vector3(0, 0, 1).applyQuaternion(rotor.exposure.quaternion).distanceTo(rotor.normal) < 1e-8)
  }
  const frame = (hotendRpm, partRpm, time) => fans.update([
    { id: 'hotend_cooling', rpm: hotendRpm, running: hotendRpm > 0 },
    { id: 'part_cooling', rpm: partRpm, running: partRpm > 0 },
  ], time)
  frame(13000, 120, 0)
  frame(13000, 120, 1 / 60)
  assert.equal(hotend.exposure.visible, true)
  assert.equal(hotend.exposure.material.opacity, 1)
  assert.equal(hotend.fadingBlades.visible, false)
  assert.equal(hotend.mount.geometry.drawRange.count, 92 * 3)
  assert.equal(part.exposure.visible, false)
  assert.equal(part.mount.geometry.drawRange.count, Infinity)
  const fixedSweep = hotend.exposure.quaternion.clone()
  frame(13000, 0, 0.041)
  assert.ok(fixedSweep.equals(hotend.exposure.quaternion))
  assert.ok(Math.abs(hotend.angle - (13000 / 60 * 0.041 * 2 * Math.PI) % (2 * Math.PI)) < 1e-12)
  frame(360, 0, 0.056)
  assert.equal(hotend.fadingBlades.visible, true)
  assert.ok(hotend.exposure.material.opacity > 0 && hotend.exposure.material.opacity < 1)
  assert.equal(hotend.exposure.material.opacity + hotend.fadingBlades.material.opacity, 1)
  frame(0, 13000, 0.071)
  assert.equal(hotend.exposure.visible, false)
  assert.equal(hotend.fadingBlades.visible, false)
  assert.equal(hotend.mount.geometry.drawRange.count, Infinity)
  assert.equal(part.exposure.visible, true)
  fans.stop()
  assert.ok(fans.rotors.every(rotor => !rotor.exposure.visible && rotor.mount.geometry.drawRange.count === Infinity))
})

test('playback selects exposure using the current duty and playback speed; seeks preserve shaft phase', async () => {
  const fans = await loadFans()
  const [hotend, , part] = fans.rotors
  fans.setPlayback(1.1, 13000, 2.5, 13000, 0.5, 0, 1)
  assert.equal(part.exposure.visible, true)
  assert.equal(hotend.exposure.visible, false)
  const phase = part.angle
  fans.setPlayback(1.1, 13000, 2.5, 13000, 0.5, 0, 0)
  assert.equal(part.exposure.visible, false)
  assert.equal(part.angle, phase)
  fans.setPlayback(1.1, 13000, 2.5, 13000, 0.5, 1, 0.01)
  assert.ok(fans.rotors.every(rotor => !rotor.exposure.visible))
  assert.equal(part.angle, phase)
})
