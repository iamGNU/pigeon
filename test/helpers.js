// Shared by the test files: starts a private server and gives pretend browsers.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import WebSocket from 'ws';
import { createApp } from '../server/app.js';

/**
 * Starts a server on a spare port with its own temporary data folder.
 * Returns { instance, base, port, dataDir, Client, newClient, raw, close }.
 */
export async function startServer(overrides = {}) {
  const dataDir = overrides.dataDir ?? fs.mkdtempSync(path.join(os.tmpdir(), 'pigeon-test-'));
  const instance = createApp({ port: 0, host: '127.0.0.1', dataDir, minFreeDiskMB: 0, ...overrides });
  const port = await instance.listen();
  const base = `http://127.0.0.1:${port}`;

  /** A pretend browser: remembers its cookie between requests. */
  class Client {
    constructor() {
      this.cookie = '';
    }

    async request(method, route, { json, body, headers = {} } = {}) {
      const res = await fetch(base + route, {
        method,
        headers: {
          ...(this.cookie ? { cookie: this.cookie } : {}),
          ...(json !== undefined ? { 'content-type': 'application/json' } : {}),
          ...headers,
        },
        body: json !== undefined ? JSON.stringify(json) : body,
      });
      for (const cookie of res.headers.getSetCookie()) this.cookie = cookie.split(';')[0];
      return res;
    }

    async call(method, route, json) {
      const res = await this.request(method, route, json === undefined ? {} : { json });
      const text = await res.text();
      let data;
      try {
        data = JSON.parse(text);
      } catch {
        data = text;
      }
      return { status: res.status, body: data };
    }

    /** Like call(), but fails the test unless the answer is 2xx. */
    async ok(method, route, json) {
      const { status, body } = await this.call(method, route, json);
      assert.ok(status >= 200 && status < 300, `${method} ${route} answered ${status}: ${JSON.stringify(body)}`);
      return body;
    }

    async boot() {
      const body = await this.ok('POST', '/api/bootstrap');
      this.me = body.me;
      this.snapshot = body;
      return body;
    }

    async rename(name) {
      const { me } = await this.ok('PATCH', '/api/me', { name });
      this.me = me;
      return me;
    }

    /** Runs the three-step upload and returns the final response. */
    async upload(channel, files, { expiresIn = '1d', text } = {}) {
      const start = await this.call('POST', '/api/uploads', {
        channel,
        expiresIn,
        text,
        files: files.map((f) => ({ name: f.name, path: f.path, size: f.data.length })),
      });
      if (start.status !== 201) return start;
      const { uploadId } = start.body;
      for (const [index, file] of files.entries()) {
        const put = await this.request('PUT', `/api/uploads/${uploadId}/files/${index}`, { body: file.data });
        assert.equal(put.status, 200);
      }
      return this.call('POST', `/api/uploads/${uploadId}/commit`);
    }

    /** Opens the live-update connection and collects the events it receives. */
    connect() {
      const ws = new WebSocket(`${base.replace('http', 'ws')}/ws`, { headers: { cookie: this.cookie } });
      this.events = [];
      ws.on('message', (data) => {
        const text = data.toString();
        if (text !== 'pong') this.events.push(JSON.parse(text));
      });
      this.ws = ws;
      return new Promise((resolve, reject) => {
        ws.once('open', resolve);
        ws.once('error', reject);
      });
    }

    /** Waits until an event matching `match` has arrived, and returns it. */
    async waitFor(match, timeoutMs = 2000) {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        const found = this.events.find(match);
        if (found) return found;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      assert.fail(`No matching live event arrived. Got: ${JSON.stringify(this.events.map((e) => e.type))}`);
    }

    disconnect() {
      this.ws?.close();
    }
  }

  async function newClient(name) {
    const client = new Client();
    await client.boot();
    if (name) await client.rename(name);
    return client;
  }

  /** A request with full control of the headers (fetch cannot set Host). */
  function raw(method, route, headers = {}) {
    return new Promise((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port, method, path: route, headers }, (res) => {
        let text = '';
        res.on('data', (chunk) => (text += chunk));
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text }));
      });
      req.on('error', reject);
      req.end();
    });
  }

  async function close() {
    await instance.close();
    if (!overrides.dataDir) fs.rmSync(dataDir, { recursive: true, force: true });
  }

  return { instance, base, port, dataDir, Client, newClient, raw, close };
}

export const adminHeaders = (dataDir) => ({
  'x-admin-token': fs.readFileSync(path.join(dataDir, 'admin-token'), 'utf8'),
});
