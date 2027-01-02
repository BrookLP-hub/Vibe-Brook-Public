'use strict';

const { integerValue, invalid, stringValue, tooLarge } = require('../errors');
const safe = require('../fs-safe');

const READ_ONLY = Object.freeze({ readOnlyHint: true, destructiveHint: false, openWorldHint: false });

function rootArgument(args) {
  return stringValue(args.root, 'root', 64);
}

function pathArgument(args) {
  const value = args.path === undefined ? '' : args.path;
  if (typeof value !== 'string' || value.length > 4096) throw invalid('Invalid path argument');
  return value;
}

function schema(properties, required) {
  return { type: 'object', properties, additionalProperties: false, required: required || [] };
}

const ROOT = { type: 'string', minLength: 1, maxLength: 64 };
const PATH = { type: 'string', maxLength: 4096 };

function createFilesModule() {
  return {
    name: 'files',
    tools: [
      {
        name: 'files_list',
        title: 'List files',
        description: 'Lists one directory inside an explicitly configured root without following symlinks.',
        inputSchema: schema({ root: ROOT, path: PATH, limit: { type: 'integer', minimum: 1, maximum: 500 } }, ['root']),
        annotations: READ_ONLY,
        async handler(args, context) {
          const limit = integerValue(args.limit, 'limit', 1, 500, 100);
          return safe.listDirectory(context.config, rootArgument(args), pathArgument(args), limit);
        }
      },
      {
        name: 'files_stat',
        title: 'Hash and stat a file',
        description: 'Returns size, MIME type and full SHA-256 for one allowed file.',
        inputSchema: schema({ root: ROOT, path: PATH }, ['root', 'path']),
        annotations: READ_ONLY,
        async handler(args, context) {
          const root = rootArgument(args);
          const opened = await safe.openFile(context.config, root, pathArgument(args));
          try {
            const sha256 = await safe.hashOpenFile(opened.handle);
            return { root, path: opened.relative, size: opened.stat.size, sha256, mimeType: safe.mimeFor(opened.relative) };
          } finally {
            await opened.handle.close();
          }
        }
      },
      {
        name: 'files_read_chunk',
        title: 'Read a binary chunk',
        description: 'Reads at most 128 KiB as Base64. Use files_stat first and verify the assembled SHA-256.',
        inputSchema: schema({
          root: ROOT,
          path: PATH,
          offset: { type: 'integer', minimum: 0 },
          length: { type: 'integer', minimum: 1, maximum: 131072 }
        }, ['root', 'path']),
        annotations: READ_ONLY,
        async handler(args, context) {
          const root = rootArgument(args);
          const offset = integerValue(args.offset, 'offset', 0, Number.MAX_SAFE_INTEGER, 0);
          const length = integerValue(args.length, 'length', 1, context.config.chunkBytes, context.config.chunkBytes);
          const opened = await safe.openFile(context.config, root, pathArgument(args));
          try {
            const buffer = Buffer.alloc(Math.min(length, Math.max(0, opened.stat.size - offset)));
            let bytesRead = 0;
            if (buffer.length > 0) {
              const read = await opened.handle.read(buffer, 0, buffer.length, offset);
              bytesRead = read.bytesRead;
            }
            const data = buffer.subarray(0, bytesRead);
            return {
              root,
              path: opened.relative,
              offset,
              size: opened.stat.size,
              bytes: bytesRead,
              nextOffset: offset + bytesRead,
              eof: offset + bytesRead >= opened.stat.size,
              encoding: 'base64',
              data: data.toString('base64')
            };
          } finally {
            await opened.handle.close();
          }
        }
      },
      {
        name: 'files_read_text',
        title: 'Read text lines',
        description: 'Reads a bounded line window from a UTF-8 text file without a byte-offset UTF-8 boundary problem.',
        inputSchema: schema({
          root: ROOT,
          path: PATH,
          offset: { type: 'integer', minimum: 0 },
          limit: { type: 'integer', minimum: 1, maximum: 1000 }
        }, ['root', 'path']),
        annotations: READ_ONLY,
        async handler(args, context) {
          const root = rootArgument(args);
          const offset = integerValue(args.offset, 'offset', 0, Number.MAX_SAFE_INTEGER, 0);
          const limit = integerValue(args.limit, 'limit', 1, 1000, 200);
          const opened = await safe.openFile(context.config, root, pathArgument(args));
          try {
            const text = await opened.handle.readFile({ encoding: 'utf8' });
            const lines = text.split(/\r?\n/);
            if (lines.length && lines[lines.length - 1] === '') lines.pop();
            const selected = lines.slice(offset, offset + limit);
            const result = {
              root,
              path: opened.relative,
              offset,
              lineCount: lines.length,
              lines: selected,
              nextOffset: offset + selected.length,
              eof: offset + selected.length >= lines.length
            };
            if (Buffer.byteLength(JSON.stringify(result), 'utf8') > context.config.textBytes) throw tooLarge('Text window exceeds the response limit; reduce limit');
            return result;
          } finally {
            await opened.handle.close();
          }
        }
      }
    ]
  };
}

module.exports = { createFilesModule };
