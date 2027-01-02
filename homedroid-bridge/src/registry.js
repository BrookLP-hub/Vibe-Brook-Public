'use strict';

const { invalid, notFound, objectValue } = require('./errors');

function createRegistry(modules) {
  const tools = new Map();
  for (const module of modules || []) {
    if (!module || typeof module.name !== 'string' || !Array.isArray(module.tools)) throw invalid('Invalid capability module');
    for (const tool of module.tools) {
      if (!tool || typeof tool.name !== 'string' || typeof tool.handler !== 'function') throw invalid('Invalid tool in module ' + module.name);
      if (tools.has(tool.name)) throw invalid('Duplicate tool: ' + tool.name);
      tools.set(tool.name, tool);
    }
  }
  return Object.freeze({
    list() {
      return Array.from(tools.values()).map((tool) => ({
        name: tool.name,
        title: tool.title,
        description: tool.description,
        inputSchema: tool.inputSchema,
        annotations: tool.annotations
      }));
    },
    get(name) {
      const tool = tools.get(String(name || ''));
      if (!tool) throw notFound('Unknown tool: ' + String(name || '').slice(0, 64));
      return tool;
    },
    async call(name, args, context) {
      const tool = this.get(name);
      return tool.handler(objectValue(args === undefined ? {} : args, 'arguments'), context);
    }
  });
}

module.exports = { createRegistry };
