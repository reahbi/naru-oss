import assert from 'node:assert/strict';
import test from 'node:test';

import {
  assertValidSerial,
  parseAdbDevicesOutput,
  summarizeUiAutomatorXml,
} from '@/modules/side-view/android-device.service.js';

test('T6: parseAdbDevicesOutput classifies USB, Wi-Fi, and emulator devices accurately', () => {
  const sample = [
    'List of devices attached',
    'R3CN80ABCDE            device usb:1-1 product:c2q model:SM_N986N device:c2q transport_id:1',
    '198.51.100.42:5555      device product:c2q model:Test_Phone transport_id:2',
    'emulator-5554          device product:sdk_gphone64_arm64 model:sdk_gphone64_arm64 transport_id:3',
    'OFFLINE123             unauthorized',
  ].join('\n');
  const parsed = parseAdbDevicesOutput(sample);
  assert.equal(parsed.length, 4);
  assert.equal(parsed[0].kind, 'physical_usb');
  assert.equal(parsed[0].name, 'SM N986N');
  assert.equal(parsed[1].kind, 'physical_wifi');
  assert.equal(parsed[2].kind, 'emulator');
  assert.equal(parsed[3].status, 'unauthorized');
});

test('T6: assertValidSerial rejects shell injection characters', () => {
  assert.equal(assertValidSerial('emulator-5554'), 'emulator-5554');
  assert.equal(assertValidSerial('198.51.100.5:41235'), '198.51.100.5:41235');
  assert.throws(() => assertValidSerial('emu; rm -rf /'));
  assert.throws(() => assertValidSerial('$(whoami)'));
});

test('T6: summarizeUiAutomatorXml extracts clickable labels and bounds compactly', () => {
  const xml = `
    <hierarchy rotation="0">
      <node index="0" text="" resource-id="" class="android.widget.FrameLayout" clickable="false" bounds="[0,0][1080,2400]">
        <node index="1" text="Sign in" resource-id="com.example:id/btn_login" class="android.widget.Button" clickable="true" bounds="[100,800][980,920]" />
        <node index="2" text="" content-desc="Close dialog" resource-id="" class="android.widget.ImageButton" clickable="true" bounds="[940,60][1040,160]" />
      </node>
    </hierarchy>
  `;
  const summary = summarizeUiAutomatorXml(xml);
  assert.match(summary, /Button\[click\] "Sign in" \[100,800\]\[980,920\] #btn_login/);
  assert.match(summary, /ImageButton\[click\] "Close dialog"/);
});
