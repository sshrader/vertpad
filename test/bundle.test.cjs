// Loads the built browser bundle in a bare browser-like context, so a bundle that cannot start never ships unnoticed.
const fs = require('fs'), vm = require('vm'), assert = require('assert');
const ctx = { console, setTimeout, clearTimeout, setInterval, clearInterval, queueMicrotask, TextEncoder, TextDecoder, URL, URLSearchParams, AbortController, fetch, Headers, Request, Response, WebSocket: globalThis.WebSocket, crypto: globalThis.crypto, atob, btoa, structuredClone };
ctx.window = ctx.self = ctx.globalThis = ctx;
ctx.location = { origin: 'http://localhost', protocol: 'http:', host: 'localhost' };
ctx.navigator = { userAgent: 'test' };
vm.createContext(ctx);
try { vm.runInContext(fs.readFileSync(__dirname + '/../dist/launch.js', 'utf8') + '\nthis.__api = VertPadLaunch;', ctx); }
catch (e) { // the bundle is minified, so print only the error and where it happened
  console.log('BUNDLE ERROR: ' + (e && e.name) + ': ' + String(e && e.message).slice(0, 400));
  console.log(String(e && e.stack).split('\n').filter((l) => /^\s+at /.test(l)).slice(0, 5).map((l) => l.slice(0, 200)).join('\n'));
  const at = /evalmachine\.<anonymous>:(\d+):(\d+)/.exec(String(e && e.stack));
  if (at) console.log('NEAR: ' + fs.readFileSync(__dirname + '/../dist/launch.js', 'utf8').split('\n')[at[1] - 1].slice(Math.max(0, at[2] - 250), +at[2] + 100));
  process.exit(1);
}
for (const name of ['launchBatch', 'creatorFees', 'claimCreatorFees', 'pumpCoinFees', 'payOutPumpFees', 'pumpCreatorFees', 'claimPumpCreatorFees', 'addPumpSplit', 'createPlatform']) assert.strictEqual(typeof ctx.__api[name], 'function', name + ' is missing');
console.log('Bundle loads');
process.exit(0);
