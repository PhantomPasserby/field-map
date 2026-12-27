"""Checks the trail the test walked. Usage: check_trail.py "My finds.geojson" """
import json, math, sys

fs = json.load(open(sys.argv[1]))['features']
trail = next(f for f in fs if f['properties']['type'] == 'trail')
pieces, times = trail['geometry']['coordinates'], trail['properties']['times']
step = lambda a, b: math.hypot((b[0] - a[0]) * 109640, (b[1] - a[1]) * 110600)
n, longest = 0, 0
for p in pieces:
    t = times[n:n + len(p)]; n += len(p)
    longest = max(longest, t[-1] - t[0])
    print(len(p), 'steps,', t[-1] - t[0], 's,', round(sum(map(step, p, p[1:]))), 'm, longest step', round(max(map(step, p, p[1:]), default=0)), 'm')
assert longest > 95, 'the trail broke while the app was in the background'
assert len(pieces) >= 2, 'closing the app did not leave a gap'
assert all(step(a, b) <= 60 for p in pieces for a, b in zip(p, p[1:])), 'a gap was joined up as if walked'
assert any(f['properties']['type'] == 'car' for f in fs), 'the car was not saved'
print('Trail is good')
