import { createHash, randomUUID } from 'node:crypto';
import type { ContentType } from '../../lib/classify.js';
import { DEFAULT_CATEGORY } from '../../lib/m3u.js';
import { badRequest, conflict, notFound } from '../../lib/errors.js';
import type { CatalogService } from '../catalog/catalog.service.js';
import type { CategoryRecord } from '../catalog/shared.js';
import type { AuditLog } from '../history/audit.js';

export type { CategoryRecord };

/** Id of a category known only from the catalog entries: the same on every installation. */
const derivedId = (type: ContentType, name: string) => 'g' + createHash('sha256').update(`${type}\0${name}`).digest('hex').slice(0, 20);

export interface CategoryView extends CategoryRecord {
  count: number;
  enabledCount: number;
  /** Entries the stream-check bot disabled (stream did not work); it re-enables them when they work again. */
  autoDisabledCount: number;
  playlists: string[];
}

/**
 * Categories are the `group-title` values of the catalog entries. The registry only adds what the
 * M3U files cannot hold: admin display order and empty categories. It is shared admin data
 * (admin/categories.json in the catalog repository), published with the catalog. Categories that
 * only exist in the entries are listed with a derived id and stored once an admin action touches them.
 */
export class CategoriesService {
  constructor(
    private readonly catalog: CatalogService,
    private readonly audit: AuditLog,
  ) {}

  /** Stored records plus the categories found only in the entries (a fresh copy, safe to modify). */
  private sync(): CategoryRecord[] {
    const reg = structuredClone(this.catalog.sharedData().categories);
    for (const e of this.catalog.allEntries()) {
      if (!e.group) continue;
      if (!reg.some((c) => c.type === e.type && c.name === e.group)) {
        reg.push({ id: derivedId(e.type, e.group), name: e.group, type: e.type, order: reg.filter((c) => c.type === e.type).length });
      }
    }
    return reg;
  }

  private store(reg: CategoryRecord[]) {
    this.catalog.updateShared((d) => {
      d.categories = reg;
    });
  }

  list(type?: ContentType): CategoryView[] {
    const reg = this.sync();
    const entries = this.catalog.allEntries();
    return reg
      .filter((c) => !type || c.type === type)
      .sort((a, b) => (a.type === b.type ? a.order - b.order : a.type.localeCompare(b.type)))
      .map((c) => {
        const members = entries.filter((e) => e.type === c.type && e.group === c.name);
        return {
          ...c,
          count: members.length,
          enabledCount: members.filter((e) => !e.disabled).length,
          autoDisabledCount: members.filter((e) => e.autoDisabled).length,
          playlists: [...new Set(members.map((e) => e.playlistId))],
        };
      });
  }

  uncategorized(type?: ContentType) {
    return this.catalog.allEntries().filter((e) => !e.group && (!type || e.type === type)).length;
  }

  private get(id: string): CategoryRecord {
    const c = this.sync().find((x) => x.id === id);
    if (!c) throw notFound('Category not found');
    return c;
  }

  create(user: string, input: { name: string; type: ContentType }): CategoryRecord {
    const reg = this.sync();
    const name = input.name.trim();
    if (reg.some((c) => c.type === input.type && c.name.toLowerCase() === name.toLowerCase())) {
      throw conflict(`Category "${name}" already exists`);
    }
    const rec = { id: randomUUID(), name, type: input.type, order: reg.filter((c) => c.type === input.type).length };
    this.store([...reg, rec]);
    this.audit.record({ user, action: 'category.created', targetType: 'category', targetId: rec.id, targetName: name, after: input, status: 'info' });
    return rec;
  }

  update(user: string, id: string, input: { name?: string; type?: ContentType }): CategoryRecord {
    const reg = this.sync();
    const c = reg.find((x) => x.id === id);
    if (!c) throw notFound('Category not found');
    const count = this.catalog.allEntries({ type: c.type, group: c.name }).length;
    if (input.type && input.type !== c.type) {
      if (count > 0) throw conflict('Only empty categories can change type. Move the channels to another category first.', { count }, 'CATEGORY_NOT_EMPTY');
      c.type = input.type;
    }
    if (input.name && input.name.trim() !== c.name) {
      const name = input.name.trim();
      if (reg.some((x) => x.id !== id && x.type === c.type && x.name.toLowerCase() === name.toLowerCase())) {
        throw conflict(`Category "${name}" already exists`);
      }
      const old = c.name;
      const changed = this.catalog.setGroup((e) => e.type === c.type && e.group === old, name);
      c.name = name;
      this.audit.record({ user, action: 'category.renamed', targetType: 'category', targetId: id, targetName: name, before: { name: old }, after: { name, channels: changed } });
    }
    this.store(reg);
    return c;
  }

  remove(user: string, id: string, opts: { reassignTo?: string; force?: boolean }) {
    const c = this.get(id);
    const members = this.catalog.allEntries({ type: c.type, group: c.name });
    if (members.length > 0) {
      if (opts.reassignTo) {
        const target = this.get(opts.reassignTo);
        if (target.type !== c.type) throw badRequest('The target category has a different type');
        if (target.id === c.id) throw badRequest('Choose a different category');
        this.catalog.setGroup(members.map((m) => m.uid), target.name);
      } else if (opts.force) {
        this.catalog.setGroup(members.map((m) => m.uid), null);
      } else {
        throw conflict(`Category "${c.name}" contains ${members.length} channel(s)`, { count: members.length }, 'CATEGORY_NOT_EMPTY');
      }
    }
    const reg = this.sync().filter((x) => x.id !== id);
    this.store(reg);
    this.audit.record({
      user,
      action: 'category.deleted',
      targetType: 'category',
      targetId: id,
      targetName: c.name,
      before: { name: c.name, type: c.type, channels: members.length },
      after: opts.reassignTo ? { reassignedTo: reg.find((x) => x.id === opts.reassignTo)?.name } : opts.force ? { uncategorized: members.length } : undefined,
      status: members.length ? 'pending' : 'info',
    });
  }

  reorder(user: string, type: ContentType, ids: string[]) {
    const reg = this.sync();
    const pos = new Map(ids.map((id, i) => [id, i]));
    for (const c of reg) if (c.type === type && pos.has(c.id)) c.order = pos.get(c.id)!;
    this.store(reg);
    this.audit.record({ user, action: 'category.reordered', targetType: 'category', status: 'info', after: { type } });
  }

  /** Moves every entry of `type` without a category to the default category ("Інше"). */
  assignUncategorized(user: string, type: ContentType) {
    const changed = this.catalog.setGroup((e) => !e.group && e.type === type, DEFAULT_CATEGORY);
    const c = this.sync().find((x) => x.type === type && x.name === DEFAULT_CATEGORY);
    if (changed) {
      this.audit.record({ user, action: 'category.assigned', targetType: 'category', targetId: c?.id, targetName: DEFAULT_CATEGORY, after: { uncategorized: changed } });
    }
    return { changed, category: DEFAULT_CATEGORY };
  }

  assign(user: string, id: string, uids: string[]) {
    const c = this.get(id);
    const valid = this.catalog.allEntries({ type: c.type }).filter((e) => uids.includes(e.uid));
    if (valid.length !== uids.length) throw badRequest(`Some channels are not ${c.type} entries or do not exist`);
    const changed = this.catalog.setGroup(uids, c.name);
    this.audit.record({ user, action: 'category.assigned', targetType: 'category', targetId: id, targetName: c.name, after: { channels: valid.map((v) => v.name) } });
    return { changed };
  }
}
