#!/usr/bin/env python3
"""Generate the companion's own idle / talking / listening motions as VRM Animation (.vrma).

Perxona Presenter Direct mode only animates a self-supplied VRM with motions the caller passes in
(`initializeDirectWithBlobs({ motions: { idle: [vrma...], talking: [...], listening: [...] } })`).
These clips are authored here from a few hand-tuned poses plus layered sine motion, so they carry
no third-party motion data. Rotations are in VRM normalized space: every node rests at identity
(T-pose, facing +Z); the importer retargets them onto the model.

  python3 design/vrma/make_vrma.py public/companion/original.vrm public/companion/motions
"""
import json
import math
import struct
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
from glb import Glb  # noqa: E402

FPS = 30
BONES = ['hips', 'spine', 'chest', 'upperChest', 'neck', 'head',
         'leftShoulder', 'leftUpperArm', 'leftLowerArm', 'leftHand',
         'rightShoulder', 'rightUpperArm', 'rightLowerArm', 'rightHand',
         'leftUpperLeg', 'leftLowerLeg', 'leftFoot', 'rightUpperLeg', 'rightLowerLeg', 'rightFoot']
ARMS = ('Shoulder', 'UpperArm', 'LowerArm', 'Hand')


def quat(x, y, z, order):
    """Euler (radians) to quaternion [x, y, z, w], applied in `order` (intrinsic)."""
    def axis(a, angle):
        s, c = math.sin(angle / 2), math.cos(angle / 2)
        return np.array({'X': [s, 0, 0, c], 'Y': [0, s, 0, c], 'Z': [0, 0, s, c]}[a])

    def mul(a, b):
        ax, ay, az, aw = a
        bx, by, bz, bw = b
        return np.array([aw * bx + ax * bw + ay * bz - az * by, aw * by - ax * bz + ay * bw + az * bx,
                         aw * bz + ax * by - ay * bx + az * bw, aw * bw - ax * bx - ay * by - az * bz])
    angles = {'X': x, 'Y': y, 'Z': z}
    q = np.array([0.0, 0.0, 0.0, 1.0])
    for a in order:
        q = mul(q, axis(a, angles[a]))
    return q / np.linalg.norm(q)


def mirrored(left):
    out = {}
    for name, (x, y, z) in left.items():
        out['left' + name] = (x, y, z)
        out['right' + name] = (x, -y, -z)
    return out


# arms: [twist about the arm, swing forward(-)/back(+), lower(-)/raise(+)] as in the Tonari poses
REST = {
    'hips': (0, 0, 0), 'spine': (0.02, 0, 0), 'chest': (0.015, 0, 0), 'upperChest': (0, 0, 0),
    'neck': (0, 0, 0), 'head': (0.02, 0, 0),
    **mirrored({'Shoulder': (0, 0, -0.05), 'UpperArm': (0.18, -0.12, -1.22), 'LowerArm': (0, -0.22, 0), 'Hand': (0, 0, 0.08),
                'UpperLeg': (0, 0, 0.02), 'LowerLeg': (0, 0, 0), 'Foot': (0, 0, 0)}),
}


def frames(seconds, offsets):
    """offsets(t) -> {bone: (dx, dy, dz)} added to REST; returns {bone: [quats...]}, times."""
    count = int(round(seconds * FPS)) + 1
    times = np.arange(count) / FPS
    tracks = {bone: [] for bone in BONES}
    for t in times:
        extra = offsets(t)
        for bone in BONES:
            rx, ry, rz = REST.get(bone, (0, 0, 0))
            dx, dy, dz = extra.get(bone, (0, 0, 0))
            order = 'ZYX' if bone.endswith(ARMS) else 'XYZ'
            tracks[bone].append(quat(rx + dx, ry + dy, rz + dz, order))
    return times, tracks


def wave(t, period, phase=0.0):
    return math.sin(2 * math.pi * (t / period + phase))


def smooth(x):
    x = min(1.0, max(0.0, x))
    return x * x * (3 - 2 * x)


def pulse(t, start, rise, hold, fall):
    """0 -> 1 -> 0 envelope: rises at `start`, holds, falls."""
    return smooth((t - start) / rise) * (1 - smooth((t - start - rise - hold) / fall))


# Sign conventions in this normalized space (arms are [twist, swing, raise]):
#   left arm points +X: forward swing is -Y, raising is +Z.  right arm points -X: forward is +Y, raising is -Z.
#   lower arm Y bends the elbow forward with the same signs as the upper arm swing.


def idle(t):
    # a calm stand that is clearly alive: breathing at 3 s, a weight shift every 6 s with a smaller echo on the
    # half period, a slow look and tilt, and two quick head settles (loops in 6 s)
    b, sway, look = wave(t, 3), wave(t, 6), wave(t, 6, 0.25)
    shift = sway + 0.35 * wave(t, 3, 0.1)
    settle1, settle2 = pulse(t, 1.4, 0.18, 0.25, 0.5), pulse(t, 4.1, 0.2, 0.3, 0.55)
    return {
        'hips': (0, 0.05 * sway, 0.03 * shift), 'spine': (0.025 * b, 0, -0.03 * shift), 'chest': (0.025 * b, 0.03 * look, 0.01 * shift),
        'upperChest': (-0.012 * b, 0, 0), 'neck': (0.01 * settle1, 0.03 * look + 0.02 * settle2, 0),
        'head': (0.04 * wave(t, 6, 0.6) + 0.05 * settle1 - 0.03 * settle2, 0.06 * look - 0.05 * settle1 + 0.05 * settle2, 0.07 * wave(t, 6, 0.1) + 0.03 * settle2),
        'leftShoulder': (0, 0, 0.025 * b), 'rightShoulder': (0, 0, -0.025 * b),
        'leftUpperArm': (0, 0, 0.035 * b), 'rightUpperArm': (0, 0, -0.035 * b),
    }


def idle_look(t):
    # curious: glances left, then right, a little lean each time (6 s)
    left, right = pulse(t, 0.4, 0.45, 1.2, 0.55), pulse(t, 3.3, 0.45, 1.2, 0.55)
    yaw = 0.42 * left - 0.42 * right
    b = wave(t, 3)
    return {
        'hips': (0, 0.05 * (left - right), 0), 'spine': (0.025 * b, 0.05 * (left - right), 0), 'chest': (0.025 * b, 0.06 * (left - right), 0),
        'neck': (0, 0.35 * yaw, 0), 'head': (-0.05 * (left + right), 0.65 * yaw, 0.09 * (left - right)),
        'leftUpperArm': (0, 0, 0.035 * b), 'rightUpperArm': (0, 0, -0.035 * b),
    }


def idle_sway(t):
    # in a good mood: sways side to side to a light beat, head bobbing on it (6 s)
    s = wave(t, 3)
    return {
        'hips': (0, 0, 0.05 * s), 'spine': (0.02 + 0.01 * wave(t, 1.5), 0, -0.06 * s), 'chest': (0, 0, -0.03 * s),
        'neck': (0, 0, -0.03 * s), 'head': (0.03 + 0.015 * wave(t, 1.5), 0.06 * wave(t, 6), -0.1 * s),
        'leftUpperArm': (0, 0, 0.03 * s), 'rightUpperArm': (0, 0, 0.03 * s),
    }


def nods(t, times, depth=1.0):
    """Sum of quick nod envelopes (fast down, slower recover), one per start time."""
    return depth * sum(pulse(t, start, 0.12, 0.05, 0.3) for start in times)


def talking(t):
    # explaining: arms stay relaxed (procedural hand gestures read as odd on a loop); the life is in quick
    # nods on irregular beats, small head turns and a little body lean (period 4 s)
    b = wave(t, 4)
    nod = nods(t, (0.15, 1.1, 2.0, 2.75, 3.4))
    return {
        'spine': (0.015 * b + 0.01 * nod, 0.05 * wave(t, 4, 0.3), 0), 'chest': (0.02 * b + 0.01 * nod, 0.03 * wave(t, 4, 0.3), 0),
        'neck': (0.03 * nod, 0, 0), 'head': (0.09 * nod + 0.02, 0.1 * wave(t, 4) + 0.02 * wave(t, 2), 0.07 * wave(t, 4, 0.2)),
        'leftUpperArm': (0, -0.02 * b, 0.02 * b), 'rightUpperArm': (0, 0.02 * b, -0.02 * b),
    }


def talking_both(t):
    # the same with different timing, leaning the other way and tilting more, so consecutive loops differ
    b = wave(t, 4)
    nod = nods(t, (0.5, 1.35, 2.3, 3.2), 1.1)
    return {
        'spine': (0.02 * b + 0.01 * nod, -0.05 * wave(t, 4), 0), 'chest': (0.02 * b + 0.01 * nod, -0.03 * wave(t, 4), 0),
        'neck': (0.03 * nod, 0, 0), 'head': (0.09 * nod, -0.1 * wave(t, 4, 0.2) + 0.02 * wave(t, 2, 0.3), -0.08 * wave(t, 4)),
        'leftUpperArm': (0, -0.02 * b, 0.02 * b), 'rightUpperArm': (0, 0.02 * b, -0.02 * b),
    }


def listening(t):
    # attentive: a clear lean toward the user, head tilted, breathing a little faster, two nods (period 6 s)
    b = wave(t, 3)
    nod = pulse(t, 1.6, 0.2, 0.1, 0.35) + 0.8 * pulse(t, 4.2, 0.2, 0.1, 0.35)
    return {
        'hips': (0.02, 0, 0), 'spine': (0.085 + 0.012 * b, 0, 0), 'chest': (0.04 + 0.012 * b, 0, 0), 'neck': (-0.035 + 0.05 * nod, 0, 0),
        'head': (-0.05 + 0.015 * b + 0.12 * nod, 0.06 * wave(t, 6, 0.3), 0.16 + 0.03 * wave(t, 6, 0.5)),
        'leftUpperArm': (0, -0.1, 0.04), 'rightUpperArm': (0, 0.1, -0.04),
    }


def build(model, name, seconds, offsets, out):
    hb = model.doc['extensions']['VRMC_vrm']['humanoid']['humanBones']
    parents = {child: i for i, node in enumerate(model.doc['nodes']) for child in node.get('children', [])}
    by_node = {hb[bone]['node']: bone for bone in BONES if bone in hb}
    world = {bone: model.node_world(hb[bone]['node']) for bone in BONES}

    def humanoid_parent(bone):
        node = parents.get(hb[bone]['node'])
        while node is not None and node not in by_node:
            node = parents.get(node)
        return by_node.get(node)

    nodes, index = [], {}
    for bone in BONES:
        index[bone] = len(nodes)
        nodes.append({'name': bone})
    for bone in BONES:
        parent = humanoid_parent(bone)
        origin = world[parent] if parent else np.zeros(3)
        nodes[index[bone]]['translation'] = [float(v) for v in world[bone] - origin]
        if parent:
            nodes[index[parent]].setdefault('children', []).append(index[bone])
    times, tracks = frames(seconds, offsets)

    blob = bytearray()
    views, accessors = [], []

    def add(array, kind):
        array = np.asarray(array, np.float32)
        while len(blob) % 4:
            blob.append(0)
        views.append({'buffer': 0, 'byteOffset': len(blob), 'byteLength': array.nbytes})
        blob.extend(array.tobytes())
        item = {'bufferView': len(views) - 1, 'componentType': 5126, 'count': len(array), 'type': kind}
        if kind == 'SCALAR':
            item.update(min=[float(array.min())], max=[float(array.max())])
        accessors.append(item)
        return len(accessors) - 1
    time_accessor = add(times.reshape(-1, 1), 'SCALAR')
    samplers, channels = [], []
    for bone in BONES:
        samplers.append({'input': time_accessor, 'output': add(np.array(tracks[bone]), 'VEC4'), 'interpolation': 'LINEAR'})
        channels.append({'sampler': len(samplers) - 1, 'target': {'node': index[bone], 'path': 'rotation'}})
    doc = {
        'asset': {'version': '2.0', 'generator': 'Living Desktop Companion motion generator'},
        'extensionsUsed': ['VRMC_vrm_animation'],
        'extensions': {'VRMC_vrm_animation': {'specVersion': '1.0', 'humanoid': {'humanBones': {b: {'node': index[b]} for b in BONES}}}},
        'scene': 0, 'scenes': [{'nodes': [index['hips']]}], 'nodes': nodes,
        'animations': [{'name': name, 'samplers': samplers, 'channels': channels}],
        'accessors': accessors, 'bufferViews': views, 'buffers': [{'byteLength': len(blob)}],
    }
    text = json.dumps(doc, separators=(',', ':')).encode()
    text += b' ' * (-len(text) % 4)
    while len(blob) % 4:
        blob.append(0)
    path = Path(out) / f'{name}.vrma'
    path.write_bytes(struct.pack('<4sII', b'glTF', 2, 28 + len(text) + len(blob)) + struct.pack('<I4s', len(text), b'JSON') + text +
                     struct.pack('<I4s', len(blob), b'BIN\0') + bytes(blob))
    print(f'{path}: {path.stat().st_size:,} bytes, {len(times)} frames')


def main(model_path, out):
    Path(out).mkdir(parents=True, exist_ok=True)
    model = Glb(model_path)
    build(model, 'idle', 6.0, idle, out)
    build(model, 'idle_look', 6.0, idle_look, out)
    build(model, 'idle_sway', 6.0, idle_sway, out)
    build(model, 'talking', 4.0, talking, out)
    build(model, 'talking_both', 4.0, talking_both, out)
    build(model, 'listening', 6.0, listening, out)


if __name__ == '__main__':
    main(sys.argv[1], sys.argv[2])
