import { randomUUID } from 'node:crypto';
import { JsonStore } from '../../lib/store.js';

export interface Notification {
  id: string;
  at: string;
  level: 'info' | 'success' | 'warning' | 'error';
  title: string;
  message?: string;
  link?: string;
  read: boolean;
}

export class Notifications {
  private store: JsonStore<Notification[]>;
  constructor(dataDir: string) {
    this.store = new JsonStore<Notification[]>(dataDir, 'notifications.json', () => []);
  }

  push(n: Omit<Notification, 'id' | 'at' | 'read'>) {
    this.store.update((all) => {
      all.unshift({ id: randomUUID(), at: new Date().toISOString(), read: false, ...n });
      if (all.length > 100) all.length = 100;
    });
  }

  list() {
    const items = this.store.get();
    return { items: items.slice(0, 50), unread: items.filter((n) => !n.read).length };
  }

  markAllRead() {
    this.store.update((all) => all.forEach((n) => (n.read = true)));
  }
}
