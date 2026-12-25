// 020-card-sign-off.sql: existing Owner presets gain card.sign_off, once, and
// no other role does.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { createDatabaseAdapter } from '../src/db/factory.js';
import { Migrator } from '../src/db/migrator.js';
import { RoleService } from '../src/services/role.service.js';
import { ALL_PERMISSIONS, PRESET_ROLES } from '../src/shared/permissions.js';

it('adds card.sign_off to existing Owner presets only', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'muster-sign-off-'));
  const db = createDatabaseAdapter(path.join(dir, 'muster.db'));
  try {
    const migrations = path.join(process.cwd(), 'src/db/migrations');
    await new Migrator(db, migrations).run();
    const now = new Date().toISOString();
    await db.execute('INSERT INTO workspace (id, name, slug, created_at, updated_at) VALUES (?, ?, ?, ?, ?)', ['ws', 'W', 'w', now, now]);
    const roles = new RoleService(db);
    const owner = (await roles.seedPreset('ws')).find((role) => role.key === 'owner')!;
    const before = ALL_PERMISSIONS.filter((p) => p !== 'card.sign_off');
    await db.execute('UPDATE role SET permissions_json = ? WHERE id = ?', [JSON.stringify(before), owner.id]);
    await roles.create({ workspace_id: 'ws', key: 'owner_custom', name: 'Clone', permissions: [...before], is_system: false, rank: 1 });

    const sql = fs.readFileSync(path.join(migrations, '020-card-sign-off.sql'), 'utf8');
    await db.execute(sql);
    await db.execute(sql);

    expect((await roles.getByKey('ws', 'owner'))!.permissions).toEqual([...before, 'card.sign_off']);
    expect((await roles.getByKey('ws', 'owner_custom'))!.permissions).toEqual(before);
    expect(PRESET_ROLES.filter((r) => r.permissions.includes('card.sign_off')).map((r) => r.key)).toEqual(['owner']);
  } finally {
    await db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
