// Temporary: what the print window of the desktop app is on macOS, and whether the app goes on after it.
import { _electron as electron } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const script = (...lines) => { try { return execFileSync('osascript', lines.flatMap((l) => ['-e', l]), { timeout: 20000, stdio: 'pipe' }).toString().trim(); } catch (e) { return `FAILED ${String(e.stderr ?? e.message).trim()}`; } };
setTimeout(() => { console.log('gave up'); process.exit(1); }, 200000);

const app = await electron.launch({ executablePath: process.env.SUPERPROCESS_DESKTOP_APP, args: [`--user-data-dir=${mkdtempSync(join(tmpdir(), 'print-'))}`, '--lang=en-US'] });
app.process().stderr.on('data', (d) => console.log('stderr', String(d).trim().slice(0, 300)));
const pid = app.process().pid;
const page = await app.firstWindow();
const me = `(first process whose unix id is ${pid})`;
const answers = async () => (await Promise.race([page.evaluate(() => document.title), wait(4000).then(() => 'NO')]));
const windows = () => script('tell application "System Events"', 'set out to ""', 'repeat with p in (every process whose (count of windows) > 0)', 'repeat with w in windows of p', 'set out to out & (name of p) & " | " & (name of w) & " | " & (role of w) & " | " & (subrole of w) & " | sheets " & (count of sheets of w) & linefeed', 'end repeat', 'end repeat', 'return out', 'end tell');
const panel = () => script('tell application "System Events" to tell ' + me, 'set out to ""', 'repeat with w in windows', 'if (count of buttons of w) > 0 or (count of sheets of w) > 0 then', 'set out to out & "[" & (name of w) & "] buttons: "', 'repeat with b in buttons of w', 'try', 'set out to out & (title of b) & ", "', 'end try', 'end repeat', 'repeat with s in sheets of w', 'repeat with b in buttons of s', 'try', 'set out to out & "sheet button " & (title of b) & ", "', 'end try', 'end repeat', 'end repeat', 'set out to out & linefeed', 'end if', 'end repeat', 'return out', 'end tell');
const report = async (label) => { console.log(`MAC ${label}: page answers`, await answers()); console.log(windows()); console.log(panel()); };

console.log('MAC frontmost', script('tell application "System Events" to get name of first process whose frontmost is true'));
for (const id of ['setup-next', 'setup-skip', 'setup-start', 'open-sample']) await page.getByTestId(id).click();
await page.getByTestId('print-steps').waitFor();
await report('before');
await page.getByTestId('print-steps').click({ noWaitAfter: true, timeout: 8000 }).catch((e) => console.log('click:', e.message.split('\n')[0]));
await wait(8000);
await report('print window open');
console.log('MAC activate', script('tell application "System Events" to set frontmost of ' + me + ' to true'));
await wait(1000);
script('tell application "System Events" to key code 53');
await wait(3000);
await report('after Escape, app in front');
if ((await answers()) === 'NO') {
  console.log('MAC cancel', script('tell application "System Events" to tell ' + me, 'repeat with w in windows', 'repeat with b in buttons of w', 'if title of b is "Cancel" then', 'click b', 'return "clicked"', 'end if', 'end repeat', 'repeat with s in sheets of w', 'if exists button "Cancel" of s then', 'click button "Cancel" of s', 'return "clicked in sheet"', 'end if', 'end repeat', 'end repeat', 'end tell'));
  await wait(3000);
  await report('after Cancel');
}
process.exit(0);
