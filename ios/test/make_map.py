"""Makes a tiny made-up map file for the automated tests. Usage: make_map.py OUT"""
import json, struct, sys, zlib

def png(rgb):
    chunk = lambda k, d: struct.pack('>I', len(d)) + k + d + struct.pack('>I', zlib.crc32(k + d))
    rows = b''.join(b'\0' + bytes(rgb) * 256 for _ in range(256))
    return b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', 256, 256, 8, 2, 0, 0, 0)) + chunk(b'IDAT', zlib.compress(rows)) + chunk(b'IEND', b'')

fc = lambda *f: {'type': 'FeatureCollection', 'features': list(f)}
box = [[[10.05, 9.9], [10.1, 9.9], [10.1, 10.1], [10.05, 10.1], [10.05, 9.9]]]
live = {'type': 'Feature', 'geometry': {'type': 'Polygon', 'coordinates': box}, 'properties': {'title': 'TEST 1', 'kind': 'live'}}
# Strips across the walk, about 110 m wide and 110 m apart, so that some are crossed while the phone is locked.
strips = [{'type': 'Feature', 'geometry': {'type': 'Polygon', 'coordinates': [[[9.99, a], [10.01, a], [10.01, a + .001], [9.99, a + .001], [9.99, a]]]}, 'properties': {'title': f'P99/{i}', 'kind': 'live'}} for i in range(100) for a in [10 + i * .002 + .001]]
tile = png((120, 60, 30))
head = {'format': 1, 'title': 'Test map', 'asof': 'today', 'bbox': [9.5, 9.5, 10.5, 10.5], 'view': [9.9, 9.9, 10.1, 10.1],
        'toggles': [{'group': 'Keep out', 'name': 'Live', 'on': True, 'layers': ['live-l'], 'swatch': {'box': '#f00'}}],
        'layers': [{'id': 'sat', 'type': 'raster', 'source': 'sat'}, {'id': 'live-l', 'type': 'line', 'source': 'live', 'paint': {'line-color': '#f00', 'line-width': 3}}],
        'sources': {'live': fc(live, *strips)}, 'keepout': ['live'], 'taps': ['live'], 'tiles': {'7/67/60': [0, len(tile)]}, 'minzoom': 7, 'maxzoom': 7, 'credits': []}
h = json.dumps(head).encode()
open(sys.argv[1], 'wb').write(b'FLDMAP1\n' + struct.pack('<I', len(h)) + h + tile)
