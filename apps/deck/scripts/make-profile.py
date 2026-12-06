"""naru deck (M15, deck.md §12): the plugin's own Stream Deck + profile, "naru".

Keys 8 = session keys, dials 4 = strip. The plugin may switch only to profiles it ships,
so the naru screen lives here (not in the user's profile): a "naru" key on the user's
own screen comes here, and the left knob press goes back to the previous profile.
Layout of a .streamDeckProfile (zip): <outer>.sdProfile/manifest.json + Profiles/<PAGE>/manifest.json.
Fresh UUIDs on every build (a reused one blocks the import). Run: python3 scripts/make-profile.py
"""
import json, os, uuid, zipfile

root = os.path.join(os.path.dirname(__file__), '..', 'plugin', 'com.naru.deck.sdPlugin')
plugin = {'Name': 'naru deck', 'UUID': 'com.naru.deck', 'Version': json.load(open(os.path.join(root, 'manifest.json')))['Version']}

def action(uuid_, name):
    return {'ActionID': str(uuid.uuid4()), 'LinkedTitle': True, 'Name': name, 'Plugin': plugin, 'Resources': None,
            'Settings': {}, 'State': 0, 'States': [{}], 'UUID': uuid_}

page = {
    'Controllers': [
        # Session keys on the left 4x2; on a ten-key deck (5x2) the right column is next/hide and usage/archive.
        {'Type': 'Keypad', 'Actions': {**{f'{c},{r}': action('com.naru.deck.seat', 'Session key') for r in range(2) for c in range(4)},
                                        '4,0': action('com.naru.deck.sidetop', 'Next / hide'), '4,1': action('com.naru.deck.sidebottom', 'Usage / archive')}},
        {'Type': 'Encoder', 'Actions': {f'{c},0': action('com.naru.deck.strip', 'Strip zone') for c in range(4)}},
    ],
    'Icon': '', 'Name': 'naru',
}
empty = {'Controllers': [{'Type': 'Keypad', 'Actions': {}}, {'Type': 'Encoder', 'Actions': {}}], 'Icon': '', 'Name': ''}
outer, page_id, default_id = str(uuid.uuid4()).upper(), str(uuid.uuid4()), str(uuid.uuid4())
top = {'Device': {'Model': '20GBD9901', 'UUID': ''}, 'Name': 'naru',
       'Pages': {'Current': page_id, 'Default': default_id, 'Pages': [page_id]}, 'Version': '3.0'}
os.makedirs(os.path.join(root, 'profiles'), exist_ok=True)
dst = os.path.join(root, 'profiles', 'naru.streamDeckProfile')
with zipfile.ZipFile(dst, 'w', zipfile.ZIP_DEFLATED) as z:
    base = f'{outer}.sdProfile/'
    z.writestr(base + 'manifest.json', json.dumps(top, separators=(',', ':')))
    z.writestr(base + f'Profiles/{page_id.upper()}/manifest.json', json.dumps(page, ensure_ascii=False, separators=(',', ':')))
    z.writestr(base + f'Profiles/{default_id.upper()}/manifest.json', json.dumps(empty, separators=(',', ':')))
print(dst, os.path.getsize(dst), 'bytes')
