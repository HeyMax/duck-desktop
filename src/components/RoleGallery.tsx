import { useRef, useState } from 'react';
import { X, Sparkles, ArrowLeft, Check, Plus, Pencil, Upload, RotateCcw, Trash2, Download, Store } from 'lucide-react';
import type { Role, Employee } from '../engine/types';
import { useT } from '../i18n';
import { Avatar, isImageData } from './Avatar';
import { readImageFileAsCompressedDataUrl, IMAGE_ACCEPT_ATTR } from '../engine/image';
import { useEscapeKey } from '../hooks/useEscapeKey';

interface RoleGalleryProps {
  roles: Role[];
  /** 内置角色 id 列表，这些角色不显示删除按钮 */
  builtinIds: readonly string[];
  /** 预选某个角色直接进 step2（用于"新建员工"按钮） */
  initialRoleId?: string | null;
  onCreate: (employee: Employee) => void;
  onCreateNewRole: () => void;
  onEditRole: (role: Role) => void;
  onDeleteRole: (roleId: string) => void;
  onExportRole: (roleId: string) => void;
  onImportRole: (role: Role) => void;
  /** 发布到达巴扎。undefined 则不渲染按钮。 */
  onPublishToHub?: () => void;
  onClose: () => void;
}

function makeEmployee(role: Role, name: string, avatar: string): Employee {
  return {
    id: crypto.randomUUID(),
    roleId: role.id,
    name: name.trim() || role.name,
    avatar: avatar || role.icon,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
}

export function RoleGallery({
  roles,
  builtinIds,
  initialRoleId = null,
  onCreate,
  onCreateNewRole,
  onEditRole,
  onDeleteRole,
  onExportRole,
  onImportRole,
  onPublishToHub,
  onClose,
}: RoleGalleryProps) {
  const t = useT();
  useEscapeKey(onClose);
  const builtinSet = new Set(builtinIds);
  const initialRole = initialRoleId ? roles.find((r) => r.id === initialRoleId) || null : null;
  const [selectedRole, setSelectedRole] = useState<Role | null>(initialRole);
  const [empName, setEmpName] = useState(initialRole?.name || '');
  const [empAvatar, setEmpAvatar] = useState(initialRole?.icon || '');
  const [avatarError, setAvatarError] = useState<string | null>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const avatarFileRef = useRef<HTMLInputElement>(null);

  const handleAvatarUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setAvatarError(null);
    try {
      const dataUrl = await readImageFileAsCompressedDataUrl(file);
      setEmpAvatar(dataUrl);
    } catch (err) {
      setAvatarError(err instanceof Error ? err.message : 'Image processing failed');
    } finally {
      if (avatarFileRef.current) avatarFileRef.current.value = '';
    }
  };

  const resetAvatar = () => {
    if (selectedRole) setEmpAvatar(selectedRole.icon);
  };

  const handleImport = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setImportError(null);
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      if (!parsed || typeof parsed !== 'object' || !parsed.id || !parsed.name || !parsed.prompt?.system) {
        throw new Error('Invalid format — doesn\'t look like a Duck role JSON');
      }
      // 给{t('common.import')}的角色一个新 id 防止覆盖内置
      // 安全：导入的 icon 如果是 data URL 或外部 URL 一律剥掉，避免大文件污染
      // 或被注入恶意远程图片。只接受单字符 fallback。
      let safeIcon: string = typeof parsed.icon === 'string' ? parsed.icon : '';
      if (safeIcon.startsWith('data:') || safeIcon.startsWith('http://') || safeIcon.startsWith('https://')) {
        safeIcon = parsed.name?.[0] || '?';
      } else if (safeIcon.startsWith('/')) {
        // 路径引用只能指向自带 public/avatars/，第三方不能用别人 app 的资源
        safeIcon = parsed.name?.[0] || '?';
      }
      const role: Role = {
        ...parsed,
        icon: safeIcon || (parsed.name?.[0] || '?'),
        id: parsed.id + '-' + Date.now().toString(36).slice(-4),
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        userEdited: false,
      };
      onImportRole(role);
    } catch (err) {
      setImportError(err instanceof Error ? err.message : 'Import failed');
    } finally {
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  const pickRole = (role: Role) => {
    setSelectedRole(role);
    setEmpName(role.name);
    setEmpAvatar(role.icon);
  };

  const back = () => {
    setSelectedRole(null);
  };

  const confirm = () => {
    if (!selectedRole) return;
    const emp = makeEmployee(selectedRole, empName, empAvatar);
    onCreate(emp);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 animate-fade-in"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="animate-scale-in w-full max-w-[640px] rounded-[20px] bg-[color:var(--color-surface)] shadow-[var(--shadow-pop)] max-h-[86vh] overflow-hidden flex flex-col"
      >
        <div className="flex items-center justify-between px-6 pt-5 pb-4 border-b border-[color:var(--color-line)]">
          <div className="flex items-center gap-2">
            {selectedRole && (
              <button
                type="button"
                onClick={back}
                className="p-1 rounded-lg text-[color:var(--color-ink-300)] hover:bg-[color:var(--color-line-soft)] hover:text-[color:var(--color-ink-700)] transition-colors"
              >
                <ArrowLeft size={16} />
              </button>
            )}
            <h2 className="text-[16px] font-semibold text-[color:var(--color-ink-900)]">
              {selectedRole ? t('gallery.nameStep') : t('gallery.title')}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-[color:var(--color-ink-300)] hover:bg-[color:var(--color-line-soft)] hover:text-[color:var(--color-ink-700)] transition-colors"
          >
            <X size={16} />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-6 py-5">
          {!selectedRole && (
            <>
              <p className="text-[12px] text-[color:var(--color-ink-300)] mb-4 leading-[1.7]">
                {t('gallery.desc')}
              </p>
              <div className="grid grid-cols-2 gap-3">
                {roles.map((role) => (
                  <div
                    key={role.id}
                    className="group relative rounded-[14px] bg-[color:var(--color-canvas)] border border-[color:var(--color-line)] hover:border-[color:var(--color-duck-500)] hover:bg-[color:var(--color-duck-50)]/40 transition-all"
                  >
                    <button
                      type="button"
                      onClick={() => pickRole(role)}
                      className="w-full flex items-start gap-3 p-4 text-left"
                    >
                      <Avatar
                        src={role.icon}
                        size={44}
                        bgClassName="bg-[color:var(--color-surface)] shadow-[var(--shadow-card)]"
                      />
                      <div className="min-w-0 flex-1 pr-6">
                        <div className="text-[13px] font-semibold text-[color:var(--color-ink-900)] truncate">
                          {role.name}
                        </div>
                        <div className="text-[11px] text-[color:var(--color-ink-300)] mt-0.5 line-clamp-2 leading-[1.5]">
                          {role.description}
                        </div>
                      </div>
                    </button>
                    <div className="absolute top-2 right-2 flex items-center gap-0.5 opacity-0 group-hover:opacity-100 transition-all">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onExportRole(role.id);
                        }}
                        title={t('gallery.exportRole')}
                        className="p-1.5 rounded-lg text-[color:var(--color-ink-300)] hover:bg-[color:var(--color-surface)] hover:text-[color:var(--color-duck-600)] transition-colors"
                      >
                        <Download size={12} />
                      </button>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onEditRole(role);
                        }}
                        title={t('gallery.editRole')}
                        className="p-1.5 rounded-lg text-[color:var(--color-ink-300)] hover:bg-[color:var(--color-surface)] hover:text-[color:var(--color-duck-600)] transition-colors"
                      >
                        <Pencil size={12} />
                      </button>
                      {!builtinSet.has(role.id) && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onDeleteRole(role.id);
                          }}
                          title={t('gallery.deleteRole')}
                          className="p-1.5 rounded-lg text-[color:var(--color-ink-300)] hover:bg-[color:var(--color-surface)] hover:text-[color:var(--color-danger)] transition-colors"
                        >
                          <Trash2 size={12} />
                        </button>
                      )}
                    </div>
                    {role.userEdited && (
                      <div
                        title={t('gallery.edited')}
                        className="absolute bottom-2 right-3 text-[11px] text-[color:var(--color-duck-600)] font-medium"
                      >
                        {t('gallery.edited')}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </>
          )}

          {selectedRole && (
            <div className="animate-fade-up">
              <div className="flex items-center gap-3 p-4 rounded-[14px] bg-[color:var(--color-duck-50)]/60 border border-[color:var(--color-duck-200)] mb-5">
                <Avatar src={selectedRole.icon} size={44} bgClassName="bg-[color:var(--color-surface)]" />
                <div className="min-w-0 flex-1">
                  <div className="text-[11px] text-[color:var(--color-duck-700)] font-medium">
                    {t('gallery.selectedRole')}
                  </div>
                  <div className="text-[14px] font-semibold text-[color:var(--color-ink-900)] truncate">
                    {selectedRole.name}
                  </div>
                </div>
              </div>

              <label className="block text-[12px] font-medium text-[color:var(--color-ink-500)] mb-2">
                {t('gallery.nameLabel')}
              </label>
              <input
                type="text"
                className="duck-input"
                value={empName}
                autoFocus
                onChange={(e) => setEmpName(e.target.value)}
                placeholder={t('gallery.namePlaceholder')}
              />

              <label className="block text-[12px] font-medium text-[color:var(--color-ink-500)] mb-2 mt-4">
                {t('gallery.avatarLabel')}
              </label>
              <div className="flex items-center gap-4">
                <Avatar
                  src={empAvatar}
                  size={72}
                  ringClassName="ring-2 ring-[color:var(--color-line)]"
                />
                <div className="flex-1 flex flex-col gap-2">
                  <input
                    ref={avatarFileRef}
                    type="file"
                    accept={IMAGE_ACCEPT_ATTR}
                    className="hidden"
                    onChange={handleAvatarUpload}
                  />
                  <button
                    type="button"
                    onClick={() => avatarFileRef.current?.click()}
                    className="duck-btn-ghost h-9 text-[12px] justify-start px-3 self-start"
                  >
                    <Upload size={13} />
                    {t('gallery.uploadAvatar')}
                  </button>
                  {isImageData(empAvatar) && empAvatar !== selectedRole.icon && (
                    <button
                      type="button"
                      onClick={resetAvatar}
                      className="text-[11px] text-[color:var(--color-ink-300)] hover:text-[color:var(--color-ink-500)] flex items-center gap-1 px-3 self-start"
                    >
                      <RotateCcw size={11} />
                      {t('gallery.resetAvatar')}
                    </button>
                  )}
                  {avatarError && (
                    <div className="text-[11px] text-[color:var(--color-danger)]">{avatarError}</div>
                  )}
                </div>
              </div>
              <p className="mt-2 text-[11px] text-[color:var(--color-ink-300)]">
                {t('gallery.avatarHint')}
              </p>

              <div className="mt-5 rounded-[14px] bg-[color:var(--color-canvas)] border border-[color:var(--color-line)] p-3">
                <div className="text-[11px] text-[color:var(--color-ink-500)] mb-1 font-medium">
                  {t('gallery.whatHappens')}
                </div>
                <div className="text-[12px] text-[color:var(--color-ink-300)] leading-[1.7]">
                  {t('gallery.whatHappensDesc', empName.trim() || t('gallery.nameLabel'))}
                </div>
              </div>
            </div>
          )}
        </div>

        <div className="flex items-center justify-between gap-3 px-6 py-4 border-t border-[color:var(--color-line)] bg-[color:var(--color-canvas)]">
          <div className="flex items-center gap-1">
            <input
              ref={fileRef}
              type="file"
              accept="application/json"
              className="hidden"
              onChange={handleImport}
            />
            <button
              type="button"
              onClick={onCreateNewRole}
              className="duck-btn-ghost h-10 text-[12px]"
            >
              <Plus size={13} />
              {t('gallery.newRole')}
            </button>
            {onPublishToHub && (
              <button
                type="button"
                onClick={onPublishToHub}
                className="duck-btn-ghost h-10 text-[12px]"
                title="把你写的角色提交到达巴扎，通过审核后其他达客用户可装"
              >
                <Store size={13} />
                发布到达巴扎
              </button>
            )}
            <button
              type="button"
              onClick={() => fileRef.current?.click()}
              className="duck-btn-ghost h-10 text-[12px]"
              title={t('gallery.importTitle')}
            >
              <Upload size={13} />
              {t('common.import')}
            </button>
            {importError && (
              <span className="text-[11px] text-[color:var(--color-danger)] ml-2">{importError}</span>
            )}
          </div>
          {selectedRole ? (
            <button
              type="button"
              onClick={confirm}
              disabled={!empName.trim()}
              className="duck-btn-primary h-10 text-[13px] disabled:opacity-50"
            >
              <Check size={14} />
              {t('gallery.hire')}
            </button>
          ) : (
            <div className="text-[11px] text-[color:var(--color-ink-300)] flex items-center gap-1">
              <Sparkles size={12} />
              {t('gallery.pickHint')}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
