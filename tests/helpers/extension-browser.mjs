// SPDX-License-Identifier: GPL-3.0-or-later
// Runs one synthetic extension in a disposable browser profile. The profile survives
// stop() and start(), so tests can restart or kill the browser.
import { spawn, execFileSync } from 'node:child_process';
import { access, mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { chromePipe, freePort, firefoxMarionette } from '../native-protocol.mjs';
import { runtimeZip } from '../../scripts/release.mjs';
import { LIMIT_MS, recordHang, recording, traced } from './background-recorder.mjs';

const UUID = '5f0c1a52-9d1b-4f6e-8a3c-2b7d4e6f8a90';
export async function extensionBrowser({ files, firefox = false, geckoId, preferences = {}, companions = [], timeoutMs = 600000 }) {
  if (recording && !firefox) files = traced(files);
  const root = await mkdtemp(join(tmpdir(), 'gl-extension-')), profile = join(root, 'profile'), unpacked = join(root, 'extension'), archive = join(root, 'extension.xpi');
  await mkdir(profile); let child, driver, exited, id, session, lastTarget, installed = 0;
  if (firefox) await writeFile(archive, runtimeZip(files)); else for (const [name, bytes] of files) { const path = join(unpacked, name); await mkdir(dirname(path), { recursive: true }); await writeFile(path, bytes); }
  // Other synthetic extensions in the same profile: [{ files, geckoId, origins }]. `origins` are the pages they may read in Firefox.
  for (const [index, companion] of companions.entries()) { companion.path = join(root, `companion-${index}${firefox ? '.xpi' : ''}`); if (firefox) await writeFile(companion.path, runtimeZip(companion.files)); else for (const [name, bytes] of companion.files) { const path = join(companion.path, name); await mkdir(dirname(path), { recursive: true }); await writeFile(path, bytes); } }
  const privileged = async (script, args = []) => {
    await driver.send('Marionette:SetContext', { value: 'chrome' });
    try { const reply = await driver.send('WebDriver:ExecuteAsyncScript', { script: `const args=[...arguments],finish=args.pop();(async()=>{${script}})().then(value=>finish({value}),error=>finish({failure:String(error)}));`, args, newSandbox: true }), result = reply.value ?? reply; if (result.failure) throw Error(result.failure); return result.value; }
    finally { await driver.send('Marionette:SetContext', { value: 'content' }); }
  };
  async function start() {
    if (firefox) {
      let binary = process.env.FIREFOX_BIN ?? 'C:/Program Files/Mozilla Firefox/firefox.exe';
      try { await access(binary); } catch { binary = join(execFileSync('powershell.exe', ['-NoProfile', '-Command', '(Get-AppxPackage -Name Mozilla.Firefox).InstallLocation'], { windowsHide: true, encoding: 'utf8' }).trim(), 'VFS/ProgramFiles/Firefox Package Root/firefox.exe'); }
      const port = await freePort(), all = { 'marionette.port': port, 'browser.shell.checkDefaultBrowser': false, 'extensions.update.enabled': false, 'dom.max_script_run_time': 0, 'browser.sessionstore.resume_from_crash': false, 'toolkit.startup.max_resumed_crashes': -1,
        // The same extension origin and storage after a restart, as with an installed extension.
        'extensions.webextensions.uuids': JSON.stringify({ [geckoId]: UUID }), 'extensions.webextensions.keepStorageOnUninstall': true, 'extensions.webextensions.keepUuidOnUninstall': true, ...preferences };
      await writeFile(join(profile, 'user.js'), Object.entries(all).map(([name, value]) => `user_pref(${JSON.stringify(name)},${JSON.stringify(value)});\n`).join(''));
      child = spawn(binary, ['--headless', '--no-remote', '--profile', profile, '--marionette', '--remote-allow-system-access', 'about:blank'], { windowsHide: true, env: { ...process.env, MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: '1' }, stdio: 'ignore' });
      exited = new Promise(done => child.once('exit', done)); driver = await firefoxMarionette(port, { timeoutMs });
      await driver.send('WebDriver:NewSession', { capabilities: { alwaysMatch: { browserName: 'firefox' } } }); await driver.send('WebDriver:SetTimeouts', { script: timeoutMs });
      await driver.send('Addon:Install', { path: archive, temporary: true });
      for (const companion of companions) { await driver.send('Addon:Install', { path: companion.path, temporary: true }); await privileged('const {ExtensionPermissions}=ChromeUtils.importESModule("resource://gre/modules/ExtensionPermissions.sys.mjs");await ExtensionPermissions.add(args[0],{permissions:[],origins:args[1]},WebExtensionPolicy.getByID(args[0]).extension);return true;', [companion.geckoId, companion.origins]); }
    } else {
      child = spawn(process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe', ['--headless=new', '--no-first-run', '--no-default-browser-check', '--disable-background-networking', `--user-data-dir=${profile}`, '--remote-debugging-pipe', '--enable-unsafe-extension-debugging', 'about:blank'], { windowsHide: true, stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
      exited = new Promise(done => child.once('exit', done)); driver = chromePipe(child, { timeoutMs });
      ({ id } = await driver.send('Extensions.loadUnpacked', { path: unpacked })); installed = Date.now(); lastTarget = null; for (const companion of companions) companion.id = (await driver.send('Extensions.loadUnpacked', { path: companion.path })).id;
    }
  }
  /** Open a page of the extension or of `companion`, or a web address, and return a function that runs code in it. */
  async function open(path, companion = null) {
    const web = /^https?:/u.test(path);
    let evaluate;
    if (firefox) {
      const url = web ? path : await privileged('return WebExtensionPolicy.getByID(args[0]).getURL(args[1]);', [companion?.geckoId ?? geckoId, path]); await driver.send('WebDriver:Navigate', { url });
      evaluate = async code => { const reply = await driver.send('WebDriver:ExecuteAsyncScript', { script: `(async()=>{${code}})().then(value=>arguments[0]({value}),error=>arguments[0]({failure:String(error?.message??error)+' '+(error?.stack??'')}));`, args: [], newSandbox: false }), result = reply.value ?? reply; if (result.failure) throw Error(result.failure); return result.value; };
    } else {
      const { targetId } = await driver.send('Target.createTarget', { url: web ? path : `chrome-extension://${companion?.id ?? id}/${path}` }); ({ sessionId: session } = await driver.send('Target.attachToTarget', { targetId, flatten: true }));
      if (lastTarget) await driver.send('Target.closeTarget', { targetId: lastTarget }).catch(() => {}); lastTarget = targetId; const own = session;
      // Code in a page whose process ended would never answer.
      const crashed = new Promise((_, reject) => { driver.on(({ method, params, sessionId }) => { if (method === 'Inspector.targetCrashed' && sessionId === own || method === 'Target.targetCrashed' && params.targetId === targetId) reject(Error(`The process of the page crashed (${params?.status ?? 'no status'}, ${params?.errorCode ?? 'no code'}).`)); }); }); crashed.catch(() => {}); await driver.send('Target.setDiscoverTargets', { discover: true }); await driver.send('Inspector.enable', {}, own);
      evaluate = async code => { const began = new Date().toISOString(), clock = recording ? setTimeout(() => { void recordHang(driver, id, code, began, own); }, LIMIT_MS) : null; const reply = await Promise.race([driver.send('Runtime.evaluate', { expression: `(async()=>{${code}})()`, awaitPromise: true, returnByValue: true }, own), crashed]).finally(() => clearTimeout(clock)); if (reply.exceptionDetails) throw Error(reply.exceptionDetails.exception?.description ?? JSON.stringify(reply.exceptionDetails).slice(0, 900)); return reply.result.value; };
    }
    for (let attempt = 0; attempt < 200; attempt++) { if (await evaluate('return globalThis.ready===true;').catch(() => false)) return evaluate; await pause(50); }
    throw Error(`Extension page did not load: ${await evaluate('return document.documentElement.outerHTML+(globalThis.loadError??"");').catch(error => error.message)}`);
  }
  /** End the background the way the browser does when it is idle or short of memory. */
  async function stopBackground() {
    if (firefox) return privileged('const {extension}=WebExtensionPolicy.getByID(args[0]);await extension.terminateBackground({ignoreDevToolsAttached:true,disableResetIdleForTest:true});return true;', [geckoId]);
    // Chrome never starts a background again that was stopped within about 0.1 s of its installation (measured, with every version).
    await pause(Math.max(0, installed + 1500 - Date.now())); await driver.send('ServiceWorker.enable', {}, session); await driver.send('ServiceWorker.stopAllWorkers', {}, session);
  }
  async function limitStorage(bytes) { if (firefox) return; await driver.send('Storage.overrideQuotaForOrigin', { origin: `chrome-extension://${id}`, ...(bytes ? { quotaSize: bytes } : {}) }, session); }
  async function stop({ kill = false } = {}) {
    if (!child) return;
    if (!kill) { if (firefox) await driver.send('Marionette:Quit', { flags: ['eForceQuit'] }).catch(() => {}); else await driver.send('Browser.close').catch(() => {}); await Promise.race([exited, pause(5000)]); }
    driver.close?.(); if (child.exitCode === null) { if (process.platform === 'win32') try { execFileSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }); } catch { child.kill(); } else child.kill('SIGKILL'); }
    await Promise.race([exited, pause(5000)]); child = null;
  }
  async function version() { return firefox ? privileged('return Services.appinfo.version;') : (await driver.send('Browser.getVersion')).product; }
  async function dispose() {
    await stop({ kill: true });
    const target = resolve(root), base = resolve(tmpdir());
    if (target.startsWith(base + sep) && target.slice(base.length + 1).startsWith('gl-extension-')) await rm(target, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 });
  }
  try { await start(); } catch (error) { await dispose(); throw error; }
  return { open, start, stop, stopBackground, limitStorage, version, dispose, profile, get pid() { return child?.pid; }, /** Browser protocol of the open page, for measurements. */ send: (method, params = {}) => driver.send(method, params, session) };
}
