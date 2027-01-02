'use strict';

const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

function listen(server) {
  return new Promise(function (resolve, reject) {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', function () {
      resolve(server.address().port);
    });
  });
}

function close(server) {
  return new Promise(function (resolve) {
    server.close(function () { resolve(); });
    if (server.closeAllConnections) server.closeAllConnections();
  });
}

function rpc(method, params, id) {
  return {
    jsonrpc: '2.0',
    id: id === undefined ? 1 : id,
    method: method,
    params: params || {}
  };
}

function post(port, payload, token, extraHeaders) {
  const body = typeof payload === 'string' ? payload : JSON.stringify(payload);
  const headers = Object.assign({
    'Content-Type': 'application/json',
    'Content-Length': String(Buffer.byteLength(body))
  }, extraHeaders || {});
  if (token) headers.Authorization = 'Bearer ' + token;
  return new Promise(function (resolve, reject) {
    const req = http.request({
      host: '127.0.0.1',
      port: port,
      path: '/mcp',
      method: 'POST',
      headers: headers
    }, function (res) {
      const chunks = [];
      res.on('data', function (chunk) { chunks.push(chunk); });
      res.on('end', function () {
        const text = Buffer.concat(chunks).toString('utf8');
        let data = null;
        try { data = text ? JSON.parse(text) : null; } catch (err) {}
        resolve({ status: res.statusCode, headers: res.headers, data: data, text: text });
      });
    });
    req.on('error', reject);
    req.end(body);
  });
}

function jsonResponse(res, status, value) {
  const body = Buffer.from(JSON.stringify(value), 'utf8');
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Content-Length': String(body.length)
  });
  res.end(body);
}

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vibe-xbox-connector-test-'));
  t.after(function () {
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

module.exports = {
  listen: listen,
  close: close,
  rpc: rpc,
  post: post,
  jsonResponse: jsonResponse,
  tempDir: tempDir
};
