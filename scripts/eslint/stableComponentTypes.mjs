const MAP_PROPS = new Set(['components', 'nodeTypes', 'edgeTypes']);
const COMPONENT_OR_HOOK = /^([A-Z]|use[A-Z])/;

const isModuleScope = (scope) => scope.type === 'module' || scope.type === 'global';

const functionName = (block) => {
  if (block.id?.name) return block.id.name;
  let { parent } = block;
  while (parent?.type === 'CallExpression') parent = parent.parent;
  if (parent?.type === 'VariableDeclarator' && parent.id.type === 'Identifier') {
    return parent.id.name;
  }
  return '';
};

const isInComponentOrHook = (scope) => {
  for (let current = scope; current && !isModuleScope(current); current = current.upper) {
    if (current.type === 'function' && COMPONENT_OR_HOOK.test(functionName(current.block))) {
      return true;
    }
  }
  return false;
};

const findVariable = (context, node, name) => {
  for (let scope = context.sourceCode.getScope(node); scope; scope = scope.upper) {
    const variable = scope.set.get(name);
    if (variable) return variable;
  }
  return null;
};

const isMadeInRender = (variable) => !!variable && isInComponentOrHook(variable.scope);

const isRemade = (definition) => {
  if (definition?.type === 'FunctionName') return true;
  const init = definition?.type === 'Variable' ? definition.node.init : null;
  return !!init && init.type !== 'Identifier' && init.type !== 'MemberExpression';
};

export default {
  meta: {
    type: 'problem',
    schema: [],
    messages: {
      tag: 'Component type `{{name}}` is made during render, so React remounts its DOM whenever it changes. Fix: define it at module level and pass changing values through props or context.',
      map: 'The `{{prop}}` map is made during render, so every component in it remounts when it changes. Fix: use a module-level constant and pass changing values through context.',
    },
  },
  create(context) {
    return {
      JSXOpeningElement(node) {
        const { name } = node;
        if (name.type !== 'JSXIdentifier' || !/^[A-Z]/.test(name.name)) return;
        const variable = findVariable(context, node, name.name);
        if (!isMadeInRender(variable) || !isRemade(variable.defs[0])) return;
        context.report({ node, messageId: 'tag', data: { name: name.name } });
      },
      JSXAttribute(node) {
        const prop = node.name.name;
        if (
          !MAP_PROPS.has(prop) ||
          node.value?.type !== 'JSXExpressionContainer' ||
          !isInComponentOrHook(context.sourceCode.getScope(node))
        ) {
          return;
        }
        const { expression } = node.value;
        if (
          expression.type === 'Identifier' &&
          !isMadeInRender(findVariable(context, node, expression.name))
        ) {
          return;
        }
        context.report({ node, messageId: 'map', data: { prop } });
      },
    };
  },
};
