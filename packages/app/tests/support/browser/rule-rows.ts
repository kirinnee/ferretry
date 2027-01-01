/** Buttons always stand below their rule's details; every in-force Change starts at the same left edge. */
export const ruleRows = (root: ParentNode): { above: string[]; misaligned: string[] } => {
  const above = [...root.querySelectorAll('[data-rule]')].flatMap(card => {
    const about = card.querySelector('[data-rule-about]')?.getBoundingClientRect();
    if (about === undefined || about.height === 0) return [];
    return [...card.querySelectorAll('[data-rule-acts] button')]
      .filter(button => {
        const rect = button.getBoundingClientRect();
        return rect.height > 0 && rect.top < about.bottom;
      })
      .map(button => `${card.getAttribute('data-rule')}: ${button.textContent}`);
  });
  const changes = [...root.querySelectorAll('[data-rules-in-force] [data-rule-acts] button')]
    .filter(button => button.textContent?.trim() === 'Change' && button.getBoundingClientRect().height > 0)
    .map(button => {
      const range = document.createRange();
      range.selectNodeContents(button);
      return { id: button.closest('[data-rule]')?.getAttribute('data-rule'), left: range.getBoundingClientRect().left };
    });
  const left = changes.length === 0 ? 0 : Math.min(...changes.map(change => change.left));
  return {
    above,
    misaligned: changes
      .filter(change => Math.abs(change.left - left) > 1)
      .map(change => `${change.id}: ${String(change.left)}`),
  };
};
