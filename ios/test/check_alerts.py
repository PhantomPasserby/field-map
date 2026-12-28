"""Checks that the no-go alert sounded in the background, for the right strips of the made-up map. Usage: check_alerts.py LOG"""
import re, sys
rows = [re.match(r'(\d+) (\w+) played=(\w+) (\S+) (.*)', l).groups() for l in open(sys.argv[1])]
for r in rows: print(*r)
back = [r for r in rows if r[1] == 'background']
assert back, 'No alert in the background'
for _, _, played, lat, say in rows:
    strip = re.search(r'P99, (\d+)', say)
    assert strip, 'Unexpected words: ' + say
    a = 10 + int(strip[1]) * .002 + .001
    assert a - .0001 < float(lat) < a + .0011, 'Wrong place'
    assert played == 'true', 'It made no sound'
said = [r[4] for r in rows if r[4].startswith('Stop')]
print('Alerts are good:', len(rows), 'in all,', len(back), 'in the background,', len(said), 'crossings')
