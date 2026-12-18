import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { baseCommit, file, git, treePaths } from './core.ts';
import { deltaOperations, headingIds, normalized, visibleLines } from './requirements.ts';

type Operation = 'ADDED' | 'MODIFIED' | 'REMOVED' | 'RENAMED' | 'living';
type Block = { id: string; path: string; operation: Operation | undefined; text: string; kind: 'requirement' | 'scenario' };
type Change = { id: string; from: string; to: string };
type Located = { id: string; at: string };


const livingPath = (path: string) => /^openspec\/specs\/(?:.+\/)?spec\.md$/.test(path);
const deltaChange = (path: string) => path.match(/^openspec\/changes\/([^/]+)\/specs\/(?:.+\/)?spec\.md$/)?.[1];
const activeDeltaPath = (path: string) => {
  const change = deltaChange(path);
  return change && change !== 'archive';
};

function operation(section: string): Operation | undefined {
  const match = section.match(/^(ADDED|MODIFIED|REMOVED|RENAMED) REQUIREMENTS$/);
  return match?.[1] as Operation | undefined;
}

function normalizedText(text: string): string {
  return normalized(text).split('\n').map(line => line.replace(/[ \t]+$/, '')).join('\n').replace(/^\n+|\n+$/g, '');
}

function parseBlocks(path: string, source: string, living: boolean): Block[] {
  const ids = headingIds(source);
  const operations = living ? undefined : deltaOperations(source);
  const raw = normalized(source).split('\n');
  const blocks: Block[] = [];
  let section = '';
  let sectionOperation: Operation | undefined;
  let parent = false;
  let open: { id: string; start: number; operation: Operation | undefined; kind: Block['kind'] } | undefined;

  const close = (end: number) => {
    if (!open) return;
    blocks.push({
      id: open.id, path, operation: open.operation,
      text: normalizedText(raw.slice(open.start, end).join('\n')), kind: open.kind,
    });
    open = undefined;
  };

  for (const { text, index } of visibleLines(source)) {
    const top = text.match(/^##\s+(.+)$/);
    if (top) {
      close(index);
      parent = false;
      section = top[1].replace(/[ \t]+#+[ \t]*$/, '').trim().toUpperCase();
      sectionOperation = living ? 'living' : operation(section);
      continue;
    }

    const requirement = text.match(/^### Requirement: \[([^\]]+)\] (.+)$/);
    if (requirement) {
      close(index);
      parent = ids.has(requirement[1]);
      if (parent) open = { id: requirement[1], start: index, operation: sectionOperation, kind: 'requirement' };
      continue;
    }

    const scenario = text.match(/^#### Scenario: \[([^\]]+)\] (.+)$/);
    if (scenario) {
      const hasParent = parent;
      close(index);
      if (hasParent && ids.has(scenario[1])) {
        open = { id: scenario[1], start: index, operation: sectionOperation, kind: 'scenario' };
      }
      continue;
    }

    if (/^###\s/.test(text)) {
      close(index);
      parent = false;
    }
  }
  close(raw.length);

  // OpenSpec also represents removed/renamed requirements as bullets rather than blocks.
  if (!living && operations) {
    sectionOperation = undefined;
    section = '';
    for (const { text } of visibleLines(source)) {
      const top = text.match(/^##\s+(.+)$/);
      if (top) {
        section = top[1].replace(/[ \t]+#+[ \t]*$/, '').trim().toUpperCase();
        sectionOperation = operation(section);
        continue;
      }
      if (sectionOperation !== 'REMOVED' && sectionOperation !== 'RENAMED') continue;
      const bullet = text.match(/^\s*[-*+]\s+(?:(?:FROM|TO):\s*)?[\x60]?(?:###\s*Requirement:\s*)?\[([A-Z0-9-]+)\]/i);
      if (!bullet || !operations.touched.has(bullet[1])) continue;
      blocks.push({ id: bullet[1], path, operation: sectionOperation, text: normalizedText(text), kind: 'requirement' });
    }
  }
  return blocks;
}

function specPath(path: string): boolean {
  return livingPath(path) || Boolean(activeDeltaPath(path));
}

function currentPaths(root: string): string[] {
  return git(root, 'ls-files', '--cached', '--others', '--exclude-standard', '--full-name', '-z')
    .split('\0').filter(path => path && specPath(path) && file(join(root, path))).sort();
}

function basePaths(root: string, base: string): string[] {
  return [...treePaths(root, base, 'openspec/specs'), ...treePaths(root, base, 'openspec/changes')]
    .filter(specPath).sort();
}

function contentsAtBase(root: string, base: string, paths: string[]): Map<string, string> {
  return new Map(paths.map(path => [path, git(root, 'show', `${base}:${path}`)]));
}

function blocksById(sources: Map<string, string>): Map<string, Block[]> {
  const result = new Map<string, Block[]>();
  for (const [path, source] of sources) {
    const blocks = parseBlocks(path, source, livingPath(path));
    for (const block of blocks) result.set(block.id, [...(result.get(block.id) ?? []), block]);
  }
  return result;
}

function pathReasons(paths: string[], baseFiles: Map<string, string>, headFiles: Map<string, string>): string[] {
  const reasons = new Set<string>();
  for (const path of paths) {
    if (/^openspec\/changes\/archive(?:\/|$)/.test(path)) {
      reasons.add(`${path} touches archived change history`);
    } else if (/^openspec\/specs\//.test(path)) {
      reasons.add(`${path} changes a living specification`);
    } else if (path === 'docs/product/vision.md') {
      if (outsideCapabilityMap(baseFiles.get(path) ?? '') !== outsideCapabilityMap(headFiles.get(path) ?? '')) {
        reasons.add(`${path} changes content outside ## Capability map`);
      }
    } else if (!/^openspec\/changes\/[^/]+(?:\/|$)/.test(path)) {
      reasons.add(`${path} is outside active changes and the vision capability map`);
    }
  }
  return [...reasons];
}

function outsideCapabilityMap(source: string): string {
  const lines = normalized(source).split('\n');
  const visible = visibleLines(source);
  const start = visible.find(line => /^##\s+Capability map\s*#*\s*$/i.test(line.text));
  if (!start) return normalizedText(source);
  const next = visible.find(line => line.index > start.index && /^##\s/.test(line.text));
  const end = next?.index ?? lines.length;
  return normalizedText([...lines.slice(0, start.index), ...lines.slice(end)].join('\n'));
}

/** Every line of the old text is still there, in order: the edit only added lines (an example row, a clause). */
function onlyAdds(oldText: string, newText: string): boolean {
  const old = oldText.split('\n');
  let next = 0;
  for (const line of newText.split('\n')) if (next < old.length && line === old[next]) next++;
  return next === old.length;
}

function asRemoved(removed: Map<string, string>, id: string, path: string) {
  if (!removed.has(id)) removed.set(id, path);
}

function sortChanges<T extends { id: string }>(items: T[]): T[] {
  return items.sort((a, b) => a.id.localeCompare(b.id) || JSON.stringify(a).localeCompare(JSON.stringify(b)));
}

export function livingIds(root: string) {
  const requirements = new Set<string>();
  const criteria = new Set<string>();
  for (const path of currentPaths(root).filter(livingPath)) {
    for (const id of headingIds(readFileSync(join(root, path), 'utf8'))) {
      (/-AC-/.test(id) ? criteria : requirements).add(id);
    }
  }
  return { requirements: [...requirements].sort(), criteria: [...criteria].sort() };
}

export function activeCriteriaCount(root: string, change: string): number {
  const prefix = `openspec/changes/${change}/specs/`;
  let count = 0;
  for (const path of currentPaths(root).filter(path => deltaChange(path) === change && path.startsWith(prefix))) {
    count += parseBlocks(path, readFileSync(join(root, path), 'utf8'), false).filter(block => block.kind === 'scenario').length;
  }
  return count;
}

export function specDiff(root: string, ref?: string) {
  // Compare with the fork point, like `ci`: what main gained since then is not this branch's change.
  const base = git(root, 'merge-base', baseCommit(root, ref), 'HEAD').trim();
  const oldPaths = basePaths(root, base);
  const newPaths = currentPaths(root);
  const oldSources = contentsAtBase(root, base, oldPaths);
  const newSources = new Map(newPaths.map(path => [path, readFileSync(join(root, path), 'utf8')]));
  const oldById = blocksById(oldSources);
  const newById = blocksById(newSources);
  const oldFiles = new Map(oldSources);
  if (treePaths(root, base, 'docs/product/vision.md').includes('docs/product/vision.md')) {
    oldFiles.set('docs/product/vision.md', git(root, 'show', `${base}:docs/product/vision.md`));
  }
  const newFiles = new Map(newSources);
  const vision = join(root, 'docs/product/vision.md');
  if (file(vision)) newFiles.set('docs/product/vision.md', readFileSync(vision, 'utf8'));
  const changedPaths = new Set(git(root, 'diff', '--name-only', '--no-renames', '-z', base).split('\0').filter(Boolean));
  for (const path of git(root, 'ls-files', '--others', '--exclude-standard', '--full-name', '-z').split('\0')) {
    if (path) changedPaths.add(path);
  }
  const files = [...changedPaths].sort();
  const reasons = new Set(pathReasons(files, oldFiles, newFiles));
  const moved: Change[] = [];
  const added: Located[] = [];
  const modified: Located[] = [];
  const removed = new Map<string, string>();
  // The mechanical lower bound of the decision class: a requirement's statement is its rule, and so is the
  // WHEN/THEN of an existing criterion. Only new criteria and purely additive edits to criteria are completion.
  const edited = (id: string, old: Block, current: Block) => {
    if (old.kind === 'requirement') reasons.add(`${id} changes the statement of a requirement`);
    else if (!onlyAdds(old.text, current.text)) reasons.add(`${id} changes or removes lines of an existing criterion`);
    modified.push({ id, at: current.path });
  };

  for (const [id, blocks] of newById) {
    const oldBlocks = oldById.get(id) ?? [];
    const living = blocks.filter(block => block.operation === 'living');
    const deltas = blocks.filter(block => block.operation !== 'living');
    const oldLiving = oldBlocks.filter(block => block.operation === 'living');
    const oldDeltas = oldBlocks.filter(block => block.operation !== 'living');
    const wasAddedAndLiving = oldLiving.length > 0 && oldDeltas.some(block => block.operation === 'ADDED');
    if (living.length > 1 && living.length > oldLiving.length) {
      reasons.add(`${id} appears in multiple living specifications`);
    }
    if (deltas.length > 1 && deltas.length > oldDeltas.length) {
      reasons.add(`${id} appears in multiple active deltas`);
    }
    if (living.length && deltas.some(block => block.operation === 'ADDED') && !wasAddedAndLiving) {
      reasons.add(`${id} is both living and marked ADDED in an active delta`);
    }
  }

  const baseIds = new Set(oldById.keys());
  for (const [id, oldBlocks] of oldById) {
    const oldActive = oldBlocks.filter(block => block.operation !== 'living');
    const newBlocks = newById.get(id) ?? [];
    const newActive = newBlocks.filter(block => block.operation !== 'living' && block.operation !== 'REMOVED');
    const newRemoved = newBlocks.filter(block => block.operation === 'REMOVED');

    if (oldActive.some(block => block.operation !== 'REMOVED') && !newActive.length) {
      const from = oldActive[0].path;
      asRemoved(removed, id, from);
      reasons.add(`${id} was removed from its active change delta`);
    }

    if (!newBlocks.some(block => block.operation !== 'REMOVED') && !newRemoved.length) {
      const from = oldActive[0]?.path ?? oldBlocks[0].path;
      asRemoved(removed, id, from);
      reasons.add(`${id} was removed from the specifications`);
    }

    const old = oldActive[0];
    const current = newActive[0] ?? newRemoved[0];
    if (old && current) {
      if (old.operation !== current.operation) {
        reasons.add(`${id} changed delta operation from ${old.operation ?? 'unknown'} to ${current.operation ?? 'unknown'}`);
      }
      if (current.operation === 'REMOVED') {
        const unchangedRemoval = oldBlocks.some(block => block.operation === 'REMOVED' &&
          block.path === current.path && block.text === current.text);
        if (!unchangedRemoval) {
          asRemoved(removed, id, old.path);
          reasons.add(`${id} is marked REMOVED in an active delta`);
        }
      } else if (old.operation !== 'REMOVED') {
        if (old.path !== current.path) {
          const fromChange = deltaChange(old.path);
          const toChange = deltaChange(current.path);
          if (fromChange === toChange) reasons.add(`${id} moved between delta files within the same active change`);
          else if (fromChange && toChange) moved.push({ id, from: old.path, to: current.path });
        }
        if (old.text !== current.text) edited(id, old, current);
      }
    }
  }

  for (const [id, blocks] of newById) {
    const headActive = blocks.filter(block => block.operation !== 'living');
    const current = headActive.find(block => block.operation !== 'REMOVED');
    if (!current) {
      const removal = headActive.find(block => block.operation === 'REMOVED');
      if (removal && !oldById.get(id)?.some(block => block.operation === 'REMOVED' && block.path === removal.path && block.text === removal.text)) {
        const from = oldById.get(id)?.[0]?.path ?? removal.path;
        asRemoved(removed, id, from);
        reasons.add(`${id} is marked REMOVED in an active delta`);
      }
      continue;
    }

    const oldBlocks = oldById.get(id) ?? [];
    const old = oldBlocks.find(block => block.operation !== 'living') ?? oldBlocks.find(block => block.operation === 'living');
    if (!old) {
      if (current.operation !== 'ADDED' && current.kind === 'requirement') {
        reasons.add(`${id} is present in an active delta without a base specification`);
        continue;
      }
      if (current.kind === 'requirement') reasons.add(`${id} adds a requirement`);
      added.push({ id, at: current.path });
    } else if (old.operation === 'living' && old.text !== current.text) {
      edited(id, old, current);
    }
  }

  const currentIds = new Set([...newById].filter(([, blocks]) => blocks.some(block => block.operation !== 'REMOVED')).map(([id]) => id));
  for (const id of baseIds) {
    if (currentIds.has(id) || newById.get(id)?.some(block => block.operation === 'REMOVED')) continue;
    const old = oldById.get(id)![0];
    asRemoved(removed, id, old.path);
    reasons.add(`${id} was removed from the specifications`);
  }

  for (const [id, blocks] of newById) {
    for (const block of blocks) {
      const unchanged = oldById.get(id)?.some(old => old.path === block.path && old.operation === block.operation && old.text === block.text);
      if (!block.operation && !unchanged) {
        reasons.add(`${id} is in a delta without an ADDED, MODIFIED, REMOVED, or RENAMED section`);
      }
    }
  }

  const removedItems = [...removed].map(([id, from]) => ({ id, from }));
  const resultClass = reasons.size ? 'rule' : (added.length || modified.length) ? 'completion' : 'structure';
  return {
    base, class: resultClass,
    moved: sortChanges(moved), added: sortChanges(added), modified: sortChanges(modified),
    removed: sortChanges(removedItems), reasons: [...reasons].sort(), files,
  };
}
