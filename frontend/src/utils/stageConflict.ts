/** Toast copy when a stage save loses to someone else's change. */
export function stageConflictMessage(stageLabel: string, changedBy?: string | null) {
  const stage = String(stageLabel || '').trim() || 'a new stage';
  const base = `This job’s stage changed to ${stage} while you were editing. Review the change and try again.`;
  const who = String(changedBy || '').trim();
  if (!who) return base;
  return `${base} ${who} made that change.`;
}
