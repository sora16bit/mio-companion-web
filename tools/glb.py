"""Small glTF-binary toolkit used by the companion model pipeline (numpy + Pillow only)."""

import io
import json
import struct

import numpy as np
from PIL import Image

ARITY = {'SCALAR': 1, 'VEC2': 2, 'VEC3': 3, 'VEC4': 4, 'MAT4': 16}
DTYPE = {5126: '<f4', 5125: '<u4', 5123: '<u2', 5121: 'u1', 5120: 'i1', 5122: '<i2'}


def smooth(value):
    v = np.clip(value, 0.0, 1.0)
    return v * v * (3.0 - 2.0 * v)


class Glb:
    def __init__(self, filename):
        data = open(filename, 'rb').read()
        length, kind = struct.unpack_from('<I4s', data, 12)
        if data[:4] != b'glTF' or kind != b'JSON':
            raise ValueError('Expected a glTF binary file.')
        self.doc = json.loads(data[20:20 + length])
        self.buffer = bytearray(data[28 + length:28 + length + struct.unpack_from('<I', data, 20 + length)[0]])

    # ---- reading -------------------------------------------------------
    def view_bytes(self, index):
        view = self.doc['bufferViews'][index]
        start = view.get('byteOffset', 0)
        return bytes(self.buffer[start:start + view['byteLength']])

    def array(self, index):
        acc = self.doc['accessors'][index]
        arity = ARITY[acc['type']]
        dtype = np.dtype(DTYPE[acc['componentType']])
        if 'bufferView' not in acc:
            return np.zeros((acc['count'], arity), dtype)
        view = self.doc['bufferViews'][acc['bufferView']]
        offset = view.get('byteOffset', 0) + acc.get('byteOffset', 0)
        stride = view.get('byteStride', dtype.itemsize * arity)
        return np.ndarray((acc['count'], arity), dtype=dtype, buffer=self.buffer, offset=offset,
                          strides=(stride, dtype.itemsize)).copy()

    def image(self, index):
        return Image.open(io.BytesIO(self.view_bytes(self.doc['images'][index]['bufferView'])))

    def material(self, fragment):
        matches = [i for i, m in enumerate(self.doc['materials']) if fragment in m['name']]
        if len(matches) != 1:
            raise KeyError(f'{fragment}: {len(matches)} materials')
        return matches[0]

    def primitives(self, material):
        return [p for mesh in self.doc['meshes'] for p in mesh['primitives'] if p.get('material') == material]

    def geometry(self, primitive):
        attrs = primitive['attributes']
        tri = self.array(primitive['indices']).reshape(-1, 3).astype(np.int64)
        return (self.array(attrs['POSITION']).astype(np.float64), self.array(attrs['NORMAL']).astype(np.float64),
                self.array(attrs['TEXCOORD_0']).astype(np.float64), tri)

    def node_world(self, index):
        parents = {child: i for i, node in enumerate(self.doc['nodes']) for child in node.get('children', [])}
        position = np.zeros(3)
        while index is not None:
            position += np.array(self.doc['nodes'][index].get('translation', (0, 0, 0)))
            index = parents.get(index)
        return position

    def bone(self, name):
        node = self.doc['extensions']['VRMC_vrm']['humanoid']['humanBones'][name]['node']
        return self.node_world(node)

    # ---- writing -------------------------------------------------------
    def add_view(self, content, target=None):
        self.buffer.extend(b'\0' * (-len(self.buffer) % 4))
        view = {'buffer': 0, 'byteOffset': len(self.buffer), 'byteLength': len(content)}
        if target:
            view['target'] = target
        self.buffer.extend(content)
        self.doc['bufferViews'].append(view)
        return len(self.doc['bufferViews']) - 1

    def set_image(self, index, image, name=None):
        out = io.BytesIO()
        image.save(out, format='PNG', optimize=True)
        entry = self.doc['images'][index]
        entry['bufferView'] = self.add_view(out.getvalue())
        entry['mimeType'] = 'image/png'
        entry.pop('uri', None)
        if name:
            entry['name'] = name

    def compact(self):
        """Drop buffer views that nothing references any more."""
        refs = []
        for acc in self.doc['accessors']:
            if 'bufferView' in acc:
                refs.append(acc)
            if 'sparse' in acc:
                refs.extend((acc['sparse']['indices'], acc['sparse']['values']))
        refs.extend(self.doc['images'])
        old_views, old_buffer = self.doc['bufferViews'], self.buffer
        self.doc['bufferViews'], self.buffer, mapping = [], bytearray(), {}
        for entry in refs:
            index = entry['bufferView']
            if index not in mapping:
                old = old_views[index]
                start = old.get('byteOffset', 0)
                mapping[index] = self.add_view(old_buffer[start:start + old['byteLength']], old.get('target'))
                if 'byteStride' in old:
                    self.doc['bufferViews'][-1]['byteStride'] = old['byteStride']
            entry['bufferView'] = mapping[index]

    def save(self, filename):
        self.compact()
        self.buffer.extend(b'\0' * (-len(self.buffer) % 4))
        self.doc['buffers'] = [{'byteLength': len(self.buffer)}]
        text = json.dumps(self.doc, ensure_ascii=False, separators=(',', ':')).encode()
        text += b' ' * (-len(text) % 4)
        total = 28 + len(text) + len(self.buffer)
        with open(filename, 'wb') as out:
            out.write(struct.pack('<4sIII4s', b'glTF', 2, total, len(text), b'JSON') + text +
                      struct.pack('<I4s', len(self.buffer), b'BIN\0') + self.buffer)
        return total


def position_map(size, groups):
    """Rasterise triangles into UV space.

    groups: iterable of (positions, normals, uvs, triangles). Returns float arrays
    (H, W, 3) position, (H, W, 3) normal and a bool coverage mask.
    """
    pos = np.zeros((size, size, 3), np.float32)
    nrm = np.zeros((size, size, 3), np.float32)
    hit = np.zeros((size, size), bool)
    for points, normals, uvs, tri in groups:
        px = uvs * size
        for a, b, c in tri:
            p0, p1, p2 = px[a], px[b], px[c]
            x0 = max(int(np.floor(min(p0[0], p1[0], p2[0]))) - 1, 0)
            x1 = min(int(np.ceil(max(p0[0], p1[0], p2[0]))) + 1, size - 1)
            y0 = max(int(np.floor(min(p0[1], p1[1], p2[1]))) - 1, 0)
            y1 = min(int(np.ceil(max(p0[1], p1[1], p2[1]))) + 1, size - 1)
            if x1 < x0 or y1 < y0:
                continue
            den = (p1[1] - p2[1]) * (p0[0] - p2[0]) + (p2[0] - p1[0]) * (p0[1] - p2[1])
            if abs(den) < 1e-12:
                continue
            xs, ys = np.meshgrid(np.arange(x0, x1 + 1) + 0.5, np.arange(y0, y1 + 1) + 0.5)
            w0 = ((p1[1] - p2[1]) * (xs - p2[0]) + (p2[0] - p1[0]) * (ys - p2[1])) / den
            w1 = ((p2[1] - p0[1]) * (xs - p2[0]) + (p0[0] - p2[0]) * (ys - p2[1])) / den
            w2 = 1 - w0 - w1
            pad = 0.6 / max(np.sqrt(abs(den)), 1e-6)  # bleed slightly over island borders
            inside = (w0 >= -pad) & (w1 >= -pad) & (w2 >= -pad)
            if not inside.any():
                continue
            sub = (slice(y0, y1 + 1), slice(x0, x1 + 1))
            w = np.stack([w0, w1, w2], axis=-1)[inside]
            strict = (np.stack([w0, w1, w2], axis=-1) >= 0).all(axis=-1)[inside]
            target_hit = hit[sub]
            fresh = ~target_hit[inside] | strict
            idx = np.argwhere(inside)[fresh]
            pos[sub][idx[:, 0], idx[:, 1]] = (w[fresh] @ np.stack([points[a], points[b], points[c]])).astype(np.float32)
            nrm[sub][idx[:, 0], idx[:, 1]] = (w[fresh] @ np.stack([normals[a], normals[b], normals[c]])).astype(np.float32)
            target_hit[idx[:, 0], idx[:, 1]] = True
    return pos, nrm, hit


def ramp(luminance, stops, colors):
    colors = np.array(colors, np.float32)
    return np.stack([np.interp(luminance, stops, colors[:, i]) for i in range(3)], axis=-1)


def luma(rgb):
    return rgb[..., 0] * 0.299 + rgb[..., 1] * 0.587 + rgb[..., 2] * 0.114
