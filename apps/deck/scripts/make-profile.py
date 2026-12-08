"""naru deck (M15, deck.md §12 · deck-universal.md §3.2): bundled Elgato profiles.

Elgato's switchToProfile may only switch to profiles shipped inside the plugin and matched to
each DeviceType. This script generates one .streamDeckProfile zip per supported Elgato model:
  - profiles/naru.streamDeckProfile      (DeviceType 7: Stream Deck + / Mirabox N4 · N4 Pro)
  - profiles/naru-mk2.streamDeckProfile  (DeviceType 0: Stream Deck MK.2, 5x3 = 15 keys)
  - profiles/naru-mini.streamDeckProfile (DeviceType 1: Stream Deck Mini, 3x2 = 6 keys)
  - profiles/naru-xl.streamDeckProfile   (DeviceType 2: Stream Deck XL, 8x4 = 32 keys)
  - profiles/naru-neo.streamDeckProfile  (DeviceType 9: Stream Deck Neo, 4x2 = 8 keys + Info Bar)

Layout of a .streamDeckProfile (zip): <outer>.sdProfile/manifest.json + Profiles/<PAGE>/manifest.json.
Fresh UUIDs on every build (a reused one blocks the import). Run: python3 scripts/make-profile.py
"""
import json, os, uuid, zipfile

root = os.path.join(os.path.dirname(__file__), '..', 'plugin', 'com.naru.deck.sdPlugin')
plugin = {'Name': 'naru deck', 'UUID': 'com.naru.deck', 'Version': json.load(open(os.path.join(root, 'manifest.json')))['Version']}

def action(uuid_, name):
    return {
        'ActionID': str(uuid.uuid4()),
        'LinkedTitle': True,
        'Name': name,
        'Plugin': plugin,
        'Resources': None,
        'Settings': {},
        'State': 0,
        'States': [{}],
        'UUID': uuid_,
    }

def seat_grid(cols, rows, overrides=None):
    overrides = overrides or {}
    out = {}
    for r in range(rows):
        for c in range(cols):
            key = f'{c},{r}'
            if key in overrides:
                if overrides[key] is not None:
                    out[key] = action(*overrides[key])
            else:
                out[key] = action('com.naru.deck.seat', 'Session key')
    return out

def write_profile(filename, model_code, profile_name, controllers, empty_controllers):
    outer = str(uuid.uuid4()).upper()
    page_id = str(uuid.uuid4())
    default_id = str(uuid.uuid4())
    page = {'Controllers': controllers, 'Icon': '', 'Name': profile_name}
    empty = {'Controllers': empty_controllers, 'Icon': '', 'Name': ''}
    top = {
        'Device': {'Model': model_code, 'UUID': ''},
        'Name': profile_name,
        'Pages': {'Current': page_id, 'Default': default_id, 'Pages': [page_id]},
        'Version': '3.0',
    }
    os.makedirs(os.path.join(root, 'profiles'), exist_ok=True)
    dst = os.path.join(root, 'profiles', filename)
    with zipfile.ZipFile(dst, 'w', zipfile.ZIP_DEFLATED) as z:
        base = f'{outer}.sdProfile/'
        z.writestr(base + 'manifest.json', json.dumps(top, separators=(',', ':')))
        z.writestr(base + f'Profiles/{page_id.upper()}/manifest.json', json.dumps(page, ensure_ascii=False, separators=(',', ':')))
        z.writestr(base + f'Profiles/{default_id.upper()}/manifest.json', json.dumps(empty, separators=(',', ':')))
    print(dst, os.path.getsize(dst), 'bytes')

# 1. Stream Deck + / Mirabox N4 · N4 Pro (DeviceType 7): 4x2 seats + 5th col side keys + 4 strip encoders
write_profile(
    'naru.streamDeckProfile',
    '20GBD9901',
    'naru',
    [
        {'Type': 'Keypad', 'Actions': {
            **seat_grid(4, 2),
            '4,0': action('com.naru.deck.sidetop', 'Next / hide'),
            '4,1': action('com.naru.deck.sidebottom', 'Usage / archive'),
        }},
        {'Type': 'Encoder', 'Actions': {f'{c},0': action('com.naru.deck.strip', 'Strip zone') for c in range(4)}},
    ],
    [{'Type': 'Keypad', 'Actions': {}}, {'Type': 'Encoder', 'Actions': {}}],
)

# 2. Stream Deck MK.2 (DeviceType 0, 5x3 = 15 keys): back + usage on right top, 13 seats (bottom row doubles as virtual strip in D2)
write_profile(
    'naru-mk2.streamDeckProfile',
    '20GBA9901',
    'naru-mk2',
    [
        {'Type': 'Keypad', 'Actions': seat_grid(5, 3, {
            '4,0': ('com.naru.deck.back', 'Back to main'),
            '4,1': ('com.naru.deck.usage', 'Plan usage'),
        })},
    ],
    [{'Type': 'Keypad', 'Actions': {}}],
)

# 3. Stream Deck Mini (DeviceType 1, 3x2 = 6 keys): 1 back key + 5 seats (4 + "+N" when overflowing)
write_profile(
    'naru-mini.streamDeckProfile',
    '20GAI9901',
    'naru-mini',
    [
        {'Type': 'Keypad', 'Actions': seat_grid(3, 2, {
            '2,0': ('com.naru.deck.back', 'Back to main'),
        })},
    ],
    [{'Type': 'Keypad', 'Actions': {}}],
)

# 4. Stream Deck XL (DeviceType 2, 8x4 = 32 keys): back + sidetop + sidebottom on right column, 29 seats (bottom row doubles as virtual strip in D2)
write_profile(
    'naru-xl.streamDeckProfile',
    '20GAT9901',
    'naru-xl',
    [
        {'Type': 'Keypad', 'Actions': seat_grid(8, 4, {
            '7,0': ('com.naru.deck.back', 'Back to main'),
            '7,1': ('com.naru.deck.sidetop', 'Next / hide'),
            '7,2': ('com.naru.deck.sidebottom', 'Usage / archive'),
        })},
    ],
    [{'Type': 'Keypad', 'Actions': {}}],
)

# 5. Stream Deck Neo (DeviceType 9, 4x2 = 8 keys + Info Bar): 1 back key + 7 seats + Neo info bar
write_profile(
    'naru-neo.streamDeckProfile',
    '20GBJ9901',
    'naru-neo',
    [
        {'Type': 'Keypad', 'Actions': seat_grid(4, 2, {
            '3,0': ('com.naru.deck.back', 'Back to main'),
        })},
        {'Type': 'Neo', 'Actions': {'0,0': action('com.naru.deck.infobar', 'Info bar')}},
    ],
    [{'Type': 'Keypad', 'Actions': {}}, {'Type': 'Neo', 'Actions': {}}],
)
