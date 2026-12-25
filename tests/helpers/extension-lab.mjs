// SPDX-License-Identifier: GPL-3.0-or-later
// Installs real packages over each other in one disposable profile, next to a companion,
// the way an update or a return to an older version does. Synthetic data only.
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { chromePipe, firefoxMarionette, freePort } from '../native-protocol.mjs';

export async function extensionLab({ firefox = false, packages, preferences = {} }) {
  const temporary = await mkdtemp(join(tmpdir(), 'gl-lab-')), profile = join(temporary, 'profile'), extensions = {}; let child, exited, driver, role = 'gl'; await mkdir(profile);
  const unpack = async (archive, target) => { await rm(target, { recursive: true, force: true }); await mkdir(target, { recursive: true }); execFileSync(process.platform === 'win32' ? 'C:/Windows/System32/tar.exe' : 'tar', ['-xf', archive, '-C', target], { windowsHide: true }); };
  const privileged = async (script, args = []) => { await driver.send('Marionette:SetContext', { value: 'chrome' }); try { const reply = await driver.send('WebDriver:ExecuteAsyncScript', { script: 'const done=arguments[arguments.length-1];' + script, args, newSandbox: true }); return reply.value ?? reply; } finally { await driver.send('Marionette:SetContext', { value: 'content' }); } };
  async function evaluate(script) {
    if (firefox) { const reply = await driver.send('WebDriver:ExecuteAsyncScript', { script: `(async()=>{${script}})().then(arguments[arguments.length-1],e=>arguments[arguments.length-1]({__error:e.message+"\\n"+e.stack}));`, args: [], newSandbox: false }), value = reply && Object.hasOwn(reply, 'value') ? reply.value : reply; if (value?.__error) throw Error(value.__error); return value; }
    const reply = await driver.send('Runtime.evaluate', { expression: `(async()=>{${script}})()`, awaitPromise: true, returnByValue: true }, extensions[role].session); if (reply.exceptionDetails) throw Error(reply.exceptionDetails.exception?.description ?? JSON.stringify(reply.exceptionDetails).slice(0, 900)); return reply.result.value;
  }
  async function until(label, script, seconds = 30) { let last, value; for (const end = Date.now() + seconds * 1000; Date.now() < end; await pause(100)) try { value = await evaluate(script); if (value) return value; } catch (error) { last = error; } throw Error(`Timed out: ${label}. ${last?.message ?? ''} ${await evaluate('return document.body.innerText.slice(0,500);').catch(() => '')}`); }
  async function open(name, page = extensions[name].page) {
    role = name; const extension = extensions[name];
    if (firefox) await driver.send('WebDriver:Navigate', { url: await privileged('done(WebExtensionPolicy.getByID(arguments[0]).getURL(arguments[1]));', [extension.id, page]) });
    else { const { targetId } = await driver.send('Target.createTarget', { url: `chrome-extension://${extension.id}/${page}` }), former = extension.target; extension.session = (await driver.send('Target.attachToTarget', { targetId, flatten: true })).sessionId; extension.target = targetId; if (former) await driver.send('Target.closeTarget', { targetId: former }).catch(() => {}); }
    await until('page', `return document.readyState==='complete'&&location.pathname.endsWith(${JSON.stringify(page)})&&Boolean(globalThis.chrome?.runtime?.id)`);
  }
  /** Installs a package over the same extension, as replacing an unpacked folder or add-on file does. */
  async function install(name, which, page) {
    const extension = extensions[name] ??= {}, stage = join(temporary, 'extension-' + name); await unpack(packages[which], stage);
    if (firefox) { await driver.send('WebDriver:Navigate', { url: 'about:blank' }); const reply = await driver.send('Addon:Install', { path: resolve(packages[which]), temporary: true }); extension.id = reply.value ?? reply; }
    else { const { id } = await driver.send('Extensions.loadUnpacked', { path: stage }); if (extension.id) assert.equal(id, extension.id, 'the extension identity is kept'); extension.id = id; }
    const manifest = JSON.parse(await readFile(join(stage, 'manifest.json'), 'utf8')); extension.page = manifest.options_page ?? manifest.options_ui?.page ?? 'options.html'; await open(name, page); return evaluate('return chrome.runtime.getManifest().version');
  }
  async function reload() {
    if (firefox) { await driver.send('WebDriver:Navigate', { url: 'about:blank' }); assert.equal(await privileged('const {AddonManager}=ChromeUtils.importESModule("resource://gre/modules/AddonManager.sys.mjs");AddonManager.getAddonByID(arguments[0]).then(a=>a.reload()).then(()=>done(true),e=>done(e.message));', [extensions.gl.id]), true); }
    else await driver.send('Extensions.loadUnpacked', { path: join(temporary, 'extension-gl') });
  }
  async function start() {
    if (firefox) {
      let binary = process.env.FIREFOX_BIN ?? 'C:/Program Files/Mozilla Firefox/firefox.exe'; try { await access(binary); } catch { const location = execFileSync('powershell.exe', ['-NoProfile', '-Command', '(Get-AppxPackage -Name Mozilla.Firefox).InstallLocation'], { windowsHide: true, encoding: 'utf8' }).trim(); if (location) binary = join(location, 'VFS/ProgramFiles/Firefox Package Root/firefox.exe'); }
      const port = await freePort(), all = { 'marionette.port': port, 'extensions.update.enabled': false, 'browser.shell.checkDefaultBrowser': false, 'dom.max_script_run_time': 0, 'toolkit.startup.max_resumed_crashes': -1, ...preferences }; await writeFile(join(profile, 'user.js'), Object.entries(all).map(([key, value]) => `user_pref(${JSON.stringify(key)},${JSON.stringify(value)});\n`).join(''));
      child = spawn(binary, ['--headless', '--no-remote', '--profile', profile, '--marionette', '--remote-allow-system-access', 'about:blank'], { windowsHide: true, env: { ...process.env, MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: '1' }, stdio: 'ignore' }); exited = new Promise(done => child.once('exit', done));
      driver = await firefoxMarionette(port, { timeoutMs: 280000 }); await driver.send('WebDriver:NewSession', { capabilities: { alwaysMatch: { browserName: 'firefox', unhandledPromptBehavior: 'ignore' } } }); await driver.send('WebDriver:SetTimeouts', { script: 280000 });
    } else {
      child = spawn(process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe', ['--headless=new', '--no-first-run', '--no-default-browser-check', '--disable-background-networking', '--enable-precise-memory-info', '--user-data-dir=' + profile, '--remote-debugging-pipe', '--enable-unsafe-extension-debugging', 'about:blank'], { windowsHide: true, stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] }); exited = new Promise(done => child.once('exit', done));
      driver = chromePipe(child, { timeoutMs: 280000 });
    }
  }
  async function dispose() { if (firefox) await driver?.send('Marionette:Quit', { flags: ['eForceQuit'] }).catch(() => {}); if (child && child.exitCode === null) { if (process.platform === 'win32') try { execFileSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }); } catch { child.kill(); } else child.kill('SIGKILL'); } await Promise.race([exited, pause(4000)]); await rm(temporary, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 }).catch(() => {}); }
  try { await start(); } catch (error) { await dispose(); throw error; }
  return { evaluate, until, open, install, reload, dispose, extensions, get pid() { return child.pid; }, get driver() { return driver; }, privileged, temporary, profile };
}
