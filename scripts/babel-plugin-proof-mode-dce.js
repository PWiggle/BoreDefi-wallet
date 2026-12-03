'use strict';

/**
 * Metro includes every static require() in the graph, even behind a runtime
 * `if (process.env.EXPO_PUBLIC_PROOF_MODE !== '1') return`. This plugin runs
 * before babel-preset-expo and, when the env is not the literal '1', replaces
 * that gate with `return null` and removes the following require()s so Metro
 * never sees the proof screens.
 */
module.exports = function proofModeDce({ types: t }, opts = {}) {
  const proofOn =
    opts.proofOn === true ||
    (opts.proofOn !== false && process.env.EXPO_PUBLIC_PROOF_MODE === '1');

  function isProofModeOffCheck(node) {
    if (!t.isBinaryExpression(node) || node.operator !== '!==') return false;
    const { left, right } = node;
    const envLeft =
      t.isMemberExpression(left) &&
      t.isMemberExpression(left.object) &&
      t.isIdentifier(left.object.object, { name: 'process' }) &&
      t.isIdentifier(left.object.property, { name: 'env' }) &&
      (t.isIdentifier(left.property, { name: 'EXPO_PUBLIC_PROOF_MODE' }) ||
        t.isStringLiteral(left.property, { value: 'EXPO_PUBLIC_PROOF_MODE' }));
    return envLeft && t.isStringLiteral(right, { value: '1' });
  }

  return {
    name: 'proof-mode-dce',
    visitor: {
      IfStatement(path) {
        if (!isProofModeOffCheck(path.node.test)) return;
        if (proofOn) {
          path.remove();
          return;
        }
        const rest = path.getAllNextSiblings();
        path.replaceWith(t.returnStatement(t.nullLiteral()));
        rest.forEach((s) => s.remove());
      },
    },
  };
};
