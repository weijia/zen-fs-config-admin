import { useState, useEffect, useCallback } from 'react';
import { useConfigRepo } from '../context/ConfigRepoContext';
import { useRepoInstances } from '../context/RepoInstancesContext';
import { useSyncTarget } from '../context/SyncTargetContext';
import type { BackendDescriptor, BackendSyncState } from 'zen-fs-config';
import { getBackendTypeDef, getBackendTypes } from '../backend-types';
import { serializeBackend, deserializeBackend } from '../backend-config-string';
import {
  backendConnectionText,
  describeBackendConnection,
  describeBackendScope,
  formatConflictSide,
  resolveScopedBackends,
  scopeCapabilities,
  type DeclaredBackendRow,
} from '../backend-scope';
import { targetKey } from '../sync-target';
import { APP_DATA_GROUPS_DIR, LEGACY_APP_DATA_GROUPS_DIR } from '../data-group-overview';
import IdentityCandidatesCard from '../components/IdentityCandidatesCard';
import { createLogger } from '@richard432/localstorage-logger';

const log = createLogger('admin:backends');

function ConnectionBadge({ row }: { row: Pick<DeclaredBackendRow, 'connection' | 'errorMessage' | 'skipReason' | 'conflict' | 'paused'> }) {
  const color = row.paused
    ? 'var(--warning, #b8860b)'
    : row.skipReason
      ? 'var(--warning, #b8860b)'
      : row.connection === 'connected'
        ? 'var(--success)'
        : row.connection === 'failed'
          ? 'var(--danger)'
          : 'var(--text-muted)';
  return (
    <div>
      <span title={row.paused ? '本机暂停：不参与同步，也不写描述符（其它设备不受影响）' : (row.skipReason ?? row.errorMessage)} style={{ fontSize: 12, color }}>
        {backendConnectionText(row)}
      </span>
      {row.conflict && (
        <div style={{
          marginTop: 4, fontSize: 11, lineHeight: 1.6, fontFamily: 'var(--font-mono)',
          color: 'var(--text-secondary)', whiteSpace: 'pre-wrap', wordBreak: 'break-all',
        }}>
          {`远端根：${formatConflictSide(row.conflict.remote)}\n本组：${formatConflictSide(row.conflict.local)}`}
        </div>
      )}
    </div>
  );
}

export default function BackendsPage() {
  const { repo, reconnect, primaryBackendId, refreshDataGroups } = useConfigRepo();
  const { replaceBackend, refreshInstance, removeGroup } = useRepoInstances();
  const {
    selected,
    selectedOption,
    handle: targetHandle,
    opening: targetOpening,
    error: targetError,
    overview,
    selectTarget,
    retry,
  } = useSyncTarget();
  const [backends, setBackends] = useState<BackendDescriptor[]>([]);
  const [editing, setEditing] = useState<BackendDescriptor | null>(null);
  const [isNew, setIsNew] = useState(false);
  const [formState, setFormState] = useState<Partial<BackendDescriptor> & { type: string }>({ type: 'InMemory' });
  const [message, setMessage] = useState('');
  const [importStr, setImportStr] = useState('');
  const [importError, setImportError] = useState('');

  const loadBackends = useCallback(async () => {
    if (!repo) return;
    try {
      const meta = await repo.getBackends();
      setBackends(meta?.backends ?? []);
    } catch { /* file doesn't exist */ }
  }, [repo]);

  useEffect(() => { loadBackends(); }, [loadBackends]);

  const handleEdit = (b: BackendDescriptor) => {
    setEditing(b);
    setIsNew(false);
    setFormState({ ...b, type: b.type });
  };

  const handleNew = () => {
    setEditing(null);
    setIsNew(true);
    setImportStr('');
    setImportError('');
    const def = getBackendTypeDef('Gitee')!;
    const autoId = `${def.type.toLowerCase()}-${Date.now()}`;
    setFormState({ id: autoId, type: 'Gitee', options: { ...def.defaultOptions }, description: '' });
  };

  const changeType = (type: string) => {
    const def = getBackendTypeDef(type);
    const autoId = isNew ? `${type.toLowerCase()}-${Date.now()}` : (formState.id ?? '');
    setFormState({
      ...formState,
      id: autoId,
      type,
      options: def ? { ...def.defaultOptions } : {},
    });
  };

  const updateOption = (key: string, value: string) => {
    setFormState({
      ...formState,
      options: { ...(formState.options ?? {}), [key]: value },
    });
  };

  const handleImport = () => {
    setImportError('');
    const parsed = deserializeBackend(importStr.trim());
    if (!parsed || !parsed.type || !parsed.id) {
      setImportError('Invalid format. Expected: type:id:key=value,key=value');
      return;
    }
    const def = getBackendTypeDef(parsed.type);
    if (!def) {
      setImportError(`Unknown backend type: ${parsed.type}`);
      return;
    }
    setFormState({
      type: parsed.type,
      id: parsed.id,
      options: parsed.options ?? { ...def.defaultOptions },
      description: parsed.description ?? '',
    });
    setImportStr('');
    setMessage('Imported from string');
    setTimeout(() => setMessage(''), 2000);
  };

  const handleCopy = async (b: BackendDescriptor) => {
    const str = serializeBackend(b);
    try {
      await navigator.clipboard.writeText(str);
      setMessage(`Copied: ${str}`);
      setTimeout(() => setMessage(''), 3000);
    } catch {
      setMessage(`Config: ${str}`);
      setTimeout(() => setMessage(''), 5000);
    }
  };

  const handleToggleEnabled = async (b: BackendDescriptor) => {
    if (!repo || b.id === primaryBackendId) return;
    const enabled = (b as any).enabled === false;
    const updated = backends.map(x => x.id === b.id ? { ...x, enabled } : x);
    await repo.updateBackends({ version: 1, backends: updated });
    await repo.syncMetaToReplicas();
    setMessage(`${b.id} ${enabled ? 'enabled' : 'disabled'}`);
    setTimeout(() => setMessage(''), 2000);
    await loadBackends();
    await reconnect();
  };

  /**
   * 暂停 / 恢复配置同步组里某个后端在**本机**的同步。
   *
   * 与旧的 `enabled` 字段不同：暂停只写 `.meta/local/paused-backends.json`
   * （本地事实），不会跟着同步到别的设备，也不改 `.meta/backends/{id}.json`。
   * 旧版库没有这个能力时才退回 `enabled` 开关，并明确告诉用户差别。
   */
  const handleTogglePausedConfig = async (b: BackendDescriptor) => {
    if (!repo || b.id === primaryBackendId) return;
    const next = !(b as any).paused;
    const handle = repo as unknown as {
      setBackendPaused?: (id: string, paused: boolean) => Promise<void>;
    };
    if (typeof handle.setBackendPaused !== 'function') {
      await handleToggleEnabled(b);
      setMessage('当前库版本不支持本机暂停，已退回旧版 enabled 开关（该开关会同步到其它设备）');
      setTimeout(() => setMessage(''), 6000);
      return;
    }
    try {
      await handle.setBackendPaused(b.id, next);
      setMessage(`${b.id} ${next ? '已暂停（本机）' : '已恢复，正在对账'}`);
      setTimeout(() => setMessage(''), 3000);
      await loadBackends();
    } catch (err: any) {
      setMessage(`Failed to ${next ? 'pause' : 'resume'}: ${err?.message ?? err}`);
      setTimeout(() => setMessage(''), 6000);
    }
  };

  /** 数据组作用域：暂停 / 恢复某个后端在本机的同步。 */
  const handleTogglePausedData = async (row: DeclaredBackendRow) => {
    if (!targetHandle) {
      setMessage('该数据组尚未激活，无法修改后端（请先切换并打开该组）');
      setTimeout(() => setMessage(''), 5000);
      return;
    }
    const next = !row.paused;
    const handle = targetHandle as unknown as {
      setBackendPaused?: (id: string, paused: boolean) => Promise<void>;
    };
    if (typeof handle.setBackendPaused !== 'function') {
      setMessage('当前库版本不支持本机暂停，请升级 zen-fs-config');
      setTimeout(() => setMessage(''), 6000);
      return;
    }
    try {
      await handle.setBackendPaused(row.id, next);
      setMessage(`${row.id} ${next ? '已暂停（本机）' : '已恢复，正在对账'}`);
      setTimeout(() => setMessage(''), 3000);
      await refreshScope();
    } catch (err: any) {
      setMessage(`Failed to ${next ? 'pause' : 'resume'}: ${err?.message ?? err}`);
      setTimeout(() => setMessage(''), 6000);
    }
  };

  const handleSave = async () => {
    if (!formState.id || !formState.type) return;

    // 数据组作用域：写的是该组自己的权威定义（不是配置仓）。
    if (isDataScope) {
      if (isNew) {
        await handleAddDataBackend();
      } else if (editing?.id) {
        await handleEditDataBackend(editing.id);
      }
      return;
    }

    if (!repo) return;

    // Close modal immediately
    setEditing(null);
    setIsNew(false);

    if (isNew) {
      if (backends.some(b => b.id === formState.id)) {
        setMessage('Backend ID already exists');
        return;
      }
      // Use the new addBackend API — creates sync pair immediately
      try {
        await repo.addBackend(
          formState.id,
          formState.type,
          formState.options ?? {},
          formState.description,
        );
        setMessage('Replica added, syncing...');
        setTimeout(() => setMessage(''), 3000);
      } catch (err: any) {
        setMessage(`Failed to add: ${err?.message}`);
        setTimeout(() => setMessage(''), 5000);
      }
    } else {
      // Editing existing — use updateBackends + reconnect
      const newBackend: BackendDescriptor = {
        id: formState.id,
        type: formState.type,
        options: formState.options ?? {},
        description: formState.description,
      } as any;
      const updated = backends.map(b => b.id === newBackend.id ? newBackend : b);
      await repo.updateBackends({ version: 1, backends: updated });
      setMessage('Saved, reconnecting...');
      setTimeout(() => setMessage(''), 3000);
      try { await repo.syncMetaToReplicas(); } catch (err: any) {
        log.warn('[BackendsPage] syncMetaToReplicas failed:', err?.message);
      }
      try { await reconnect(); } catch (err: any) {
        log.warn('[BackendsPage] reconnect failed:', err?.message);
      }
    }
    await loadBackends();
  };

  const handleRemove = async (id: string) => {
    if (!repo) return;
    // Use the new removeBackend API — cleans up sync pair automatically
    try {
      await repo.removeBackend(id);
      setMessage(`Removed ${id}`);
      setTimeout(() => setMessage(''), 3000);
    } catch (err: any) {
      // Fallback to old method if removeBackend fails
      log.warn('[BackendsPage] removeBackend failed, using fallback:', err?.message);
      const updated = backends.filter(b => b.id !== id);
      await repo.updateBackends({ version: 1, backends: updated });
      await repo.syncMetaToReplicas();
      await reconnect();
    }
    await loadBackends();
  };

  /** 数据组作用域的写操作完成后刷新组快照（句柄与后端列表都会换新）。 */
  const refreshScope = useCallback(async () => {
    if (selected.appId === 'admin') await refreshDataGroups();
    else await refreshInstance(selected.appId);
  }, [selected.appId, refreshDataGroups, refreshInstance]);

  /** 数据组作用域：新增后端（写组内 .meta/backends/ 权威定义）。 */
  const handleAddDataBackend = async () => {
    if (!formState.id || !formState.type) return;
    if (!targetHandle) {
      setMessage('该数据组尚未激活，无法修改后端（请先切换并打开该组）');
      setTimeout(() => setMessage(''), 5000);
      return;
    }
    if (scoped.rows.some(r => r.id === formState.id)) {
      setMessage('Backend ID already exists');
      setTimeout(() => setMessage(''), 4000);
      return;
    }
    setEditing(null);
    setIsNew(false);
    try {
      await targetHandle.addBackend(
        formState.id,
        formState.type,
        formState.options ?? {},
        formState.description,
      );
      setMessage(`Backend ${formState.id} added`);
      setTimeout(() => setMessage(''), 3000);
      await refreshScope();
    } catch (err: any) {
      setMessage(`Failed to add: ${err?.message ?? err}`);
      setTimeout(() => setMessage(''), 6000);
    }
  };

  /**
   * 数据组作用域：改参数（保留 backendId）。
   * 组句柄本身没有 replace 能力，走 repo / 实例注册表的替换接口（会 dispose 旧组再重建）。
   */
  const handleEditDataBackend = async (editingId: string) => {
    if (!selected.groupId || !formState.type) return;
    setEditing(null);
    setIsNew(false);
    try {
      if (selected.appId === 'admin') {
        await repo!.replaceAppDataGroupBackend(
          selected.groupId,
          editingId,
          formState.type,
          formState.options ?? {},
          formState.description,
        );
      } else {
        await replaceBackend(
          selected.appId,
          selected.groupId,
          editingId,
          formState.type,
          formState.options ?? {},
          formState.description,
        );
      }
      setMessage(`Backend ${editingId} updated`);
      setTimeout(() => setMessage(''), 3000);
      await refreshScope();
    } catch (err: any) {
      setMessage(`Failed to update: ${err?.message ?? err}`);
      setTimeout(() => setMessage(''), 6000);
    }
  };

  /** 数据组作用域：删除后端（写墓碑，避免对端复活）。 */
  const handleRemoveDataBackend = async (id: string) => {
    if (!targetHandle) {
      setMessage('该数据组尚未激活，无法修改后端（请先切换并打开该组）');
      setTimeout(() => setMessage(''), 5000);
      return;
    }
    try {
      await targetHandle.removeBackend(id);
      setMessage(`Removed ${id}`);
      setTimeout(() => setMessage(''), 3000);
      await refreshScope();
    } catch (err: any) {
      setMessage(`Failed to remove: ${err?.message ?? err}`);
      setTimeout(() => setMessage(''), 6000);
    }
  };

  /**
   * 只删配置仓里的「登记」：描述符 + 该组在该 appId 下的后端引导副本。
   * 全部走 repo.deleteFile（写墓碑），远端副本不会把它拉回来；组内数据不动。
   *
   * 只用 IConfigRepo 的公开能力，兼容旧版库（不依赖 removeAppDataGroup 的 appId 参数）。
   */
  const removeGroupRegistration = useCallback(async (appId: string, groupId: string) => {
    if (!repo) return;
    const backendsDir = `${APP_DATA_GROUPS_DIR}/${appId}/backends`;
    let entries: string[] = [];
    try {
      entries = (await repo.rootFS.promises.readdir(backendsDir)) as unknown as string[];
    } catch { /* 目录不存在 = 没有后端引导副本 */ }

    for (const name of entries) {
      if (!name.endsWith('.json') || name.endsWith('.version')) continue;
      const path = `${backendsDir}/${name}`;
      try {
        const raw = await repo.rootFS.promises.readFile(path);
        const parsed = JSON.parse(new TextDecoder().decode(raw as any));
        // 只删归属本组的；同目录其它组的后端不碰。
        if (parsed?.groupId !== groupId) continue;
      } catch { continue; }
      try { await repo.deleteFile(path); } catch (err: any) {
        log.warn('[BackendsPage] delete backend descriptor failed:', path, err?.message);
      }
    }

    for (const path of [
      `${APP_DATA_GROUPS_DIR}/${appId}/${groupId}.json`,
      `${LEGACY_APP_DATA_GROUPS_DIR}/${appId}/${groupId}.json`,
    ]) {
      try { await repo.deleteFile(path); } catch { /* 不存在或已删 */ }
    }
  }, [repo]);

  /**
   * 删除一个数据同步组的登记（在 backends 页直接操作）。
   *
   * 只删「配置仓里的登记」——`.config/app-data-groups/{appId}/{groupId}.json`
   * 和该组在配置仓的后端描述符，全部走 deleteFile 写墓碑，避免远端副本把它
   * 拉回来。组自身后端上的数据文件一律不碰。
   */
  const handleRemoveGroup = async (appId: string, groupId: string) => {
    if (!repo) return;
    const confirmed = window.confirm(
      [
        `删除数据同步组「${groupId}」（appId=${appId}）：`,
        '',
        `· 配置仓 .config/app-data-groups/${appId}/${groupId}.json 会被删除（写墓碑并同步到远端）`,
        '· 该组在配置仓的后端描述符（引导副本）一并删除',
        '· 其它设备同步后也会失去这条登记',
        '· 组内后端上的数据文件不会被删除或搬运，该组自己的远端仓库保持原样',
        '',
        '确定继续？',
      ].join('\n'),
    );
    if (!confirmed) return;

    try {
      if (appId === 'admin') {
        // admin 自己的组：走库的完整删除（顺手 dispose 组句柄）。
        await repo.removeAppDataGroup(groupId).catch(async (err: any) => {
          log.warn('[BackendsPage] removeAppDataGroup failed, deleting descriptor only:', err?.message);
          await removeGroupRegistration(appId, groupId);
        });
        await refreshDataGroups();
      } else {
        try {
          // 该 appId 的实例已打开：交给注册表，组句柄会被正确 dispose。
          await removeGroup(appId, groupId);
        } catch (err: any) {
          // 实例没打开（或组未激活）：直接从配置仓删那条登记，同样写墓碑。
          log.warn('[BackendsPage] removeGroup failed, deleting descriptor only:', err?.message);
          await removeGroupRegistration(appId, groupId);
          await refreshDataGroups();
        }
      }
      // 删的正好是当前打开的组 → 切回配置仓作用域，别继续操作已销毁的句柄。
      if (selected.kind === 'data' && selected.appId === appId && selected.groupId === groupId) {
        selectTarget(targetKey({ kind: 'config', appId: 'admin', groupId: null }));
      }
      setMessage(`Removed data group ${appId}/${groupId}`);
      setTimeout(() => setMessage(''), 4000);
    } catch (err: any) {
      setMessage(`Failed to remove group: ${err?.message ?? err}`);
      setTimeout(() => setMessage(''), 6000);
    }
  };

  if (!repo) return <div className="loading">No repo connected</div>;

  const def = getBackendTypeDef(formState.type);
  const scope = describeBackendScope(selected);
  const caps = scopeCapabilities(selected.kind);
  const isDataScope = selected.kind === 'data';
  /** 当前数据组在配置仓里的登记项（引导副本的来源）。 */
  const overviewEntry = isDataScope && selected.groupId
    ? overview.apps
      .find(app => app.appId === selected.appId)
      ?.entries.find(entry => entry.id === selected.groupId) ?? null
    : null;
  // 组已激活时只用组内权威声明；未激活时才回退到配置组引导副本（不做并集）。
  const scoped = resolveScopedBackends(isDataScope ? targetHandle : null, overviewEntry);
  const configStates: Map<string, BackendSyncState> = repo.getBackendSyncStates();

  /** 「切换并打开该组」：失败态重试，否则重新选中触发自动打开。 */
  const handleOpenGroup = () => {
    if (!selected.groupId) return;
    if (targetError) {
      retry();
      return;
    }
    selectTarget(targetKey(selected));
  };

  return (
    <div>
      <div className="page-header">
        <div>
          <h1 className="page-title">Backends</h1>
          <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 4 }}>
            当前同步组：<strong>{selectedOption?.label ?? scope.title}</strong>
            {isDataScope && (scoped.source === 'data-group'
              ? <span className="badge" style={{ marginLeft: 6 }}>可编辑</span>
              : <span className="badge" style={{ marginLeft: 6 }}>只读（未激活）</span>)}
          </div>
        </div>
      </div>
      {message && <div style={{ marginBottom: 16, color: 'var(--success)', fontSize: 13 }}>{message}</div>}

      <IdentityCandidatesCard
        handle={targetHandle}
        onChanged={() => {
          if (!isDataScope) return;
          if (selected.appId === 'admin') void refreshDataGroups();
          else void refreshInstance(selected.appId);
        }}
      />

      {isDataScope && (
        <section style={{ marginBottom: 32 }}>
          <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 12, marginBottom: 6 }}>
            <div>
              <div style={{ fontSize: 15, fontWeight: 600 }}>{scope.title}</div>
              <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>{scope.subtitle}</div>
            </div>
            {scoped.source === 'data-group' && caps.canAdd ? (
              <button className="btn btn-primary" onClick={handleNew}>+ Add Backend</button>
            ) : (
              <span className="badge">只读</span>
            )}
          </div>
          <div style={{ fontSize: 12, color: 'var(--text-muted)', marginBottom: 10 }}>
            {scope.sourceNote}
          </div>
          {scoped.source === 'data-group' ? (
            scoped.rows.length === 0 ? (
              <div style={{ fontSize: 13, color: 'var(--text-muted)', padding: '12px 0' }}>
                该组没有声明的后端
              </div>
            ) : (
              <div className="table-wrapper">
                <table>
                  <thead><tr><th>ID</th><th>Type</th><th>Description</th><th>Config</th><th>连接状态</th><th>Actions</th></tr></thead>
                  <tbody>
                    {scoped.rows.map(b => {
                      const bdef = getBackendTypeDef(b.type);
                      return (
                        <tr key={b.id} style={{ opacity: b.paused ? 0.6 : 1 }}>
                          <td style={{ fontFamily: 'var(--font-mono)' }}>
                            {b.id}
                            {b.paused && <span className="badge" style={{ marginLeft: 6 }}>已暂停（本机）</span>}
                          </td>
                          <td><span style={{ marginRight: 6 }}>{bdef?.icon ?? '?'}</span>{bdef?.label ?? b.type}</td>
                          <td style={{ color: 'var(--text-secondary)' }}>{b.description || '-'}</td>
                          <td style={{ maxWidth: 300, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontFamily: 'var(--font-mono)', fontSize: 11, color: 'var(--text-muted)' }} title={serializeBackend(b)}>
                            {serializeBackend(b)}
                          </td>
                          <td><ConnectionBadge row={b} /></td>
                          <td>
                            <button className="btn btn-sm btn-secondary" onClick={() => handleCopy(b)} title="Copy config">📋</button>
                            {caps.canEdit && (
                              <button
                                className="btn btn-sm btn-secondary"
                                onClick={() => handleTogglePausedData(b)}
                                style={{ marginLeft: 4 }}
                                title={b.paused
                                  ? '恢复同步：立即做一次全量对账，把暂停期间的差异补齐'
                                  : '暂停该后端在本机的同步（不影响其它设备，随时可恢复）'}
                              >
                                {b.paused ? '▶ Resume' : '⏸ Pause'}
                              </button>
                            )}
                            {caps.canEdit && (
                              <button className="btn btn-sm btn-secondary" onClick={() => handleEdit(b)} style={{ marginLeft: 4 }}>Edit</button>
                            )}
                            {caps.canRemove && (
                              <button className="btn btn-sm btn-danger" onClick={() => handleRemoveDataBackend(b.id)} style={{ marginLeft: 4 }}>Remove</button>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )
          ) : scoped.source === 'bootstrap' ? (
            <div>
              <div style={{ fontSize: 12, color: 'var(--text-secondary)', padding: '4px 0 10px' }}>
                <strong>来源：配置组引导副本，尚未激活</strong>
                {targetOpening ? '（正在打开…）' : targetError ? `（打开失败：${targetError}）` : ''}
                。组内 .meta/backends/ 就绪后以组内为准，不与副本合并。
              </div>
              <div className="table-wrapper">
                <table>
                  <thead><tr><th>ID</th><th>Type</th></tr></thead>
                  <tbody>
                    {scoped.bootstrap.map(b => {
                      const bdef = getBackendTypeDef(b.type);
                      return (
                        <tr key={b.id}>
                          <td style={{ fontFamily: 'var(--font-mono)' }}>{b.id}</td>
                          <td><span style={{ marginRight: 6 }}>{bdef?.icon ?? '?'}</span>{bdef?.label ?? b.type}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              <button
                className="btn btn-sm btn-primary"
                style={{ marginTop: 8 }}
                onClick={handleOpenGroup}
                disabled={targetOpening}
              >
                切换并打开该组
              </button>
            </div>
          ) : (
            <div style={{ fontSize: 13, color: targetError ? 'var(--danger)' : 'var(--text-muted)', padding: '12px 0' }}>
              {targetOpening
                ? '正在打开当前数据组…'
                : targetError
                  ? `打开失败：${targetError}`
                  : '当前数据组尚未打开'}
            </div>
          )}
        </section>
      )}

      {!isDataScope && (
        <section style={{ marginBottom: 32 }}>
          <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 12, marginBottom: 6 }}>
            <div>
              <div style={{ fontSize: 15, fontWeight: 600 }}>该 appId 已登记的数据组（来自配置仓）</div>
              <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                列出配置仓 .config/app-data-groups/ 下所有 appId 的登记项：可打开对应数据组，
                也可直接删除登记（写墓碑同步到远端，组内后端的数据文件不动）
              </div>
            </div>
            <span className="badge">可打开 / 可删除</span>
          </div>
          <div style={{ fontSize: 12, color: 'var(--text-muted)', marginBottom: 10 }}>
            后端数来自描述符里的引导副本；组激活后以组内 .meta/backends/ 为准。
          </div>
          {overview.total === 0 ? (
            <div style={{ fontSize: 13, color: 'var(--text-muted)', padding: '12px 0' }}>
              配置仓里还没有登记的数据组
            </div>
          ) : (
            <div className="table-wrapper">
              <table>
                <thead><tr><th>appId</th><th>组 id</th><th>后端数</th><th>后端数来源</th><th>Actions</th></tr></thead>
                <tbody>
                  {overview.apps.flatMap(app => app.entries.map(entry => {
                    const jumpable = entry.parsed && entry.isDataSync;
                    return (
                      <tr key={`${app.appId}/${entry.id}`}>
                        <td style={{ fontFamily: 'var(--font-mono)' }}>{app.appId}</td>
                        <td style={{ fontFamily: 'var(--font-mono)' }}>
                          {entry.id}
                          {entry.name && <span style={{ marginLeft: 6, color: 'var(--text-secondary)' }}>{entry.name}</span>}
                          {!jumpable && <span className="badge" style={{ marginLeft: 6 }}>不可打开</span>}
                        </td>
                        <td>{entry.backendsCount}</td>
                        <td style={{ color: 'var(--text-secondary)' }}>
                          {entry.backendsSource === 'data-group' ? '组内声明（权威）' : '引导副本'}
                        </td>
                        <td>
                          <button
                            className="btn btn-sm btn-secondary"
                            disabled={!jumpable}
                            onClick={() => selectTarget(targetKey({ kind: 'data', appId: app.appId, groupId: entry.id }))}
                          >
                            打开
                          </button>
                          <button
                            className="btn btn-sm btn-danger"
                            style={{ marginLeft: 4 }}
                            onClick={() => handleRemoveGroup(app.appId, entry.id)}
                            title="删除这条登记（写墓碑，组内数据不动）"
                          >
                            删除
                          </button>
                        </td>
                      </tr>
                    );
                  }))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      <section>
        <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 12, marginBottom: 6 }}>
          <div>
            <div style={{ fontSize: 15, fontWeight: 600 }}>
              {isDataScope ? '配置同步组（admin）后端（仓库级）' : '配置同步组（admin）后端'}
            </div>
            <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
              {isDataScope ? '与上方数据组无关，仅影响 admin 配置仓' : scope.subtitle}
            </div>
          </div>
          {!isDataScope && caps.canAdd && <button className="btn btn-primary" onClick={handleNew}>+ Add Backend</button>}
        </div>
        {!isDataScope && (
          <div style={{ fontSize: 12, color: 'var(--text-muted)', marginBottom: 10 }}>
            {scope.sourceNote}
          </div>
        )}
        <div className="table-wrapper">
          <table>
            <thead><tr><th>ID</th><th>Type</th><th>Description</th><th>Config</th><th>Status</th><th>连接状态</th><th>Actions</th></tr></thead>
            <tbody>
              {backends.map(b => {
                const bdef = getBackendTypeDef(b.type);
                const isPrimary = b.id === primaryBackendId;
                const isEnabled = isPrimary || (b as any).enabled !== false;
                const isPaused = (b as any).paused === true;
                return (
                  <tr key={b.id} style={{ opacity: isPaused ? 0.6 : isEnabled ? 1 : 0.5 }}>
                    <td style={{ fontFamily: 'var(--font-mono)' }}>
                      {b.id} {isPrimary && <span className="badge badge-primary" style={{ marginLeft: 4 }}>primary</span>}
                      {isPaused && <span className="badge" style={{ marginLeft: 4 }}>已暂停（本机）</span>}
                    </td>
                    <td><span style={{ marginRight: 6 }}>{bdef?.icon ?? '?'}</span>{bdef?.label ?? b.type}</td>
                    <td style={{ color: 'var(--text-secondary)' }}>{b.description || '-'}</td>
                    <td style={{ maxWidth: 300, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontFamily: 'var(--font-mono)', fontSize: 11, color: 'var(--text-muted)' }} title={serializeBackend(b)}>
                      {serializeBackend(b)}
                    </td>
                    <td>
                      {isPrimary ? (
                        <span style={{ fontSize: 12, color: 'var(--success)' }}>always on</span>
                      ) : (
                        <label
                          style={{ cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 4, fontSize: 12 }}
                          title="暂停只在本机生效：不写描述符、不随同步传到其它设备；恢复时会立即做一次全量对账"
                        >
                          <input
                            type="checkbox"
                            checked={isPaused}
                            onChange={() => handleTogglePausedConfig(b)}
                          />
                          {isPaused ? '暂停（本机）' : '同步中'}
                        </label>
                      )}
                    </td>
                    <td>
                      {isPrimary ? (
                        <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>本地主存储</span>
                      ) : (
                        <ConnectionBadge row={{ ...describeBackendConnection(configStates.get(b.id)), paused: isPaused }} />
                      )}
                    </td>
                    <td>
                      <button className="btn btn-sm btn-secondary" onClick={() => handleCopy(b)} title="Copy config">📋</button>
                      <button className="btn btn-sm btn-secondary" onClick={() => handleEdit(b)} style={{ marginLeft: 4 }}>Edit</button>
                      {!isPrimary && (
                        <button className="btn btn-sm btn-danger" onClick={() => handleRemove(b.id)} style={{ marginLeft: 4 }}>Remove</button>
                      )}
                    </td>
                  </tr>
                );
              })}
              {backends.length === 0 && <tr><td colSpan={7} style={{ textAlign: 'center', color: 'var(--text-muted)' }}>No backends configured</td></tr>}
            </tbody>
          </table>
        </div>
      </section>
      {(editing !== null || isNew) && (
        <div className="modal-overlay" onClick={() => { setEditing(null); setIsNew(false); }}>
          <div className="modal" onClick={e => e.stopPropagation()}>
            <div className="modal-title">{isNew ? 'Add Backend' : `Edit: ${editing?.id}`}</div>

            <div className="form-group">
              <label className="form-label">Type</label>
              <select className="form-input" value={formState.type} onChange={e => changeType(e.target.value)} disabled={!isNew}>
                {getBackendTypes().map(bt => <option key={bt.type} value={bt.type}>{bt.icon} {bt.label}</option>)}
              </select>
            </div>

            <div className="form-group">
              <label className="form-label">ID</label>
              <input className="form-input" value={formState.id ?? ''} onChange={e => setFormState({ ...formState, id: e.target.value })} disabled={!isNew} style={{ fontFamily: 'var(--font-mono)', fontSize: 13 }} />
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
              {def?.fields.map(field => (
                <div key={field.key} className="form-group" style={{ margin: 0 }}>
                  <label className="form-label">{field.label} {field.required && <span style={{ color: 'var(--danger)' }}>*</span>}</label>
                  {field.type === 'select' ? (
                    <select
                      className="form-input"
                      value={(formState.options as any)?.[field.key] ?? ''}
                      onChange={e => updateOption(field.key, e.target.value)}
                    >
                      {field.options?.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
                    </select>
                  ) : (
                    <input
                      className="form-input"
                      type={field.type}
                      value={(formState.options as any)?.[field.key] ?? ''}
                      onChange={e => updateOption(field.key, e.target.value)}
                      placeholder={field.placeholder}
                    />
                  )}
                </div>
              ))}
            </div>

            <div className="form-group">
              <label className="form-label">Description</label>
              <input className="form-input" value={formState.description ?? ''} onChange={e => setFormState({ ...formState, description: e.target.value })} />
            </div>

            {isNew && (
              <div className="form-group">
                <label className="form-label">Import from config string</label>
                <div style={{ display: 'flex', gap: 8 }}>
                  <input
                    className="form-input"
                    value={importStr}
                    onChange={e => setImportStr(e.target.value)}
                    placeholder="type:id:key=value,key=value"
                    style={{ fontFamily: 'var(--font-mono)', fontSize: 12 }}
                  />
                  <button className="btn btn-sm btn-secondary" onClick={handleImport}>Import</button>
                </div>
                <p className="form-hint">Format: type:id:key=value,key=value (e.g. GitHub:my-repo:owner=weijia,repo=zen-fs-config)</p>
                {importError && <div style={{ color: 'var(--danger)', fontSize: 12, marginTop: 4 }}>{importError}</div>}
              </div>
            )}

            <div className="modal-actions">
              <button className="btn btn-secondary" onClick={() => { setEditing(null); setIsNew(false); }}>Cancel</button>
              <button className="btn btn-primary" onClick={handleSave}>Save</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
