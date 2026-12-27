const membersOf = (node) => node.properties ?? node.members ?? node.body;

export default {
  meta: {
    type: 'layout',
    messages: {
      blank:
        'Blank line inside an object or type literal. Fix: delete the blank line; Prettier keeps it, so nothing else will.',
    },
    schema: [],
  },
  create(context) {
    const { lines } = context.sourceCode;
    const check = (node) => {
      const edges = [
        node.loc.start.line,
        ...membersOf(node).flatMap((member) => [member.loc.start.line, member.loc.end.line]),
        node.loc.end.line,
      ];
      for (let index = 0; index < edges.length; index += 2) {
        for (let line = edges[index] + 1; line < edges[index + 1]; line += 1) {
          if (lines[line - 1].trim() === '') {
            context.report({
              loc: { start: { line, column: 0 }, end: { line, column: 0 } },
              messageId: 'blank',
            });
          }
        }
      }
    };
    return {
      ObjectExpression: check,
      ObjectPattern: check,
      TSTypeLiteral: check,
      TSInterfaceBody: check,
    };
  },
};
