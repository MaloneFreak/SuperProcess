// Temporary: shows the real print window of the desktop app and photographs the screen.
import { _electron as electron } from '@playwright/test';
import { execSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, existsSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const out = resolve('tmp-print');
const win = process.platform === 'win32';
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const sh = (cmd) => { try { const s = execSync(cmd, { timeout: 30000 }).toString().trim(); if (s) console.log(s); } catch (e) { console.log('FAILED', cmd, e.message, String(e.stdout)); } };
const ps = (name, script) => { const f = join(out, `${name}.ps1`); writeFileSync(f, script); sh(`powershell -NoProfile -ExecutionPolicy Bypass -File "${f}"`); };
const shot = (name) => {
  const file = join(out, `${name}.png`);
  if (!win) return sh(`screencapture -x "${file}"`);
  ps('shot', `Add-Type -AssemblyName System.Windows.Forms,System.Drawing
$b=[System.Windows.Forms.Screen]::PrimaryScreen.Bounds
$i=New-Object System.Drawing.Bitmap $b.Width,$b.Height
$g=[System.Drawing.Graphics]::FromImage($i)
$g.CopyFromScreen($b.Location,[System.Drawing.Point]::Empty,$b.Size)
$i.Save('${file}')`);
};
const keys = (text) => win
  ? ps('keys', `Add-Type -AssemblyName System.Windows.Forms\n[System.Windows.Forms.SendKeys]::SendWait('${text}')`)
  : sh(`osascript -e 'tell application "System Events" to ${text}'`);

setTimeout(() => { console.log('gave up'); process.exit(1); }, 150000);
if (win) sh('powershell -NoProfile -Command "Get-Printer | Format-Table Name,DriverName; Get-CimInstance Win32_Printer | Select Name,Default"');
const profile = mkdtempSync(join(tmpdir(), 'print-'));
const app = await electron.launch({ executablePath: process.env.SUPERPROCESS_DESKTOP_APP, args: [`--user-data-dir=${profile}`, '--lang=pt-BR'] });
const page = await app.firstWindow();
page.on('console', (m) => console.log('console', m.type(), m.text()));
for (const id of ['setup-next', 'setup-skip', 'setup-start', 'open-sample']) await page.getByTestId(id).click();
await page.getByTestId('print-steps').click({ noWaitAfter: true, timeout: 8000 }).catch((e) => console.log('click:', e.message.split('\n')[0]));
await wait(8000);
shot('1-window');
const windows = () => win
  ? ps('windows', 'Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes\n$e=[System.Windows.Automation.AutomationElement]::RootElement\n$c=[System.Windows.Automation.Condition]::TrueCondition\nforeach($w in $e.FindAll("Children",$c)){"window: "+$w.Current.Name; foreach($d in $w.FindAll("Children",$c)){if($d.Current.ControlType.ProgrammaticName -eq "ControlType.Window"){"  dialog: "+$d.Current.Name}}}')
  : sh(`osascript -e 'tell application "System Events" to tell (first process whose name contains "SuperProcess") to get {name of windows, count of sheets of window 1, name of buttons of sheet 1 of window 1}'`);
console.log('--- print window open'); windows();
const pdf = join(out, 'printed.pdf');
if (win) {
  keys('{ENTER}'); await wait(6000); shot('2-after-enter');
  keys(pdf.replace(/[+^%~(){}[\]]/g, '{$&}')); await wait(1000); keys('{ENTER}'); await wait(6000); shot('3-saved');
} else {
  keys('key code 53'); await wait(3000); shot('2-cancelled');
}
console.log('--- afterwards'); windows();
if (existsSync(pdf)) {
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const { readFileSync } = await import('node:fs');
  const doc = await getDocument({ data: new Uint8Array(readFileSync(pdf)) }).promise;
  console.log('pages', doc.numPages);
  for (let n = 1; n <= doc.numPages; n++) console.log((await (await doc.getPage(n)).getTextContent()).items.map((i) => i.str + (i.hasEOL ? '\n' : '')).join(''));
}
console.log('pdf', existsSync(pdf) && statSync(pdf).size);
console.log('window answers:', await Promise.race([page.title(), wait(5000).then(() => 'NO')]));
process.exit(0);
