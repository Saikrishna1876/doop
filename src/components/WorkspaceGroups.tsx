import { useEffect, useRef, useState } from 'react'
import type { WorkspaceDetail, WorkspaceMember } from '../../shared/types'
import type { UserGroup } from '../../shared/folders'
import { api, errorMessage } from '../lib/api'
import { posthog } from '../lib/posthog'
import { useT } from '../lib/i18n'
import { Avatar } from './ui/avatar'
import { Button } from './ui/button'
import { CardBody, CardDescription, CardHeader, CardTitle, SettingsCard } from './ui/card'
import { Checkbox } from './ui/checkbox'
import { ConfirmDialog } from './ui/alert-dialog'
import { IconButton } from './ui/icon-button'
import { EditIcon, GroupIcon, PlusIcon, TrashIcon, XIcon } from './ui/icons'
import { Input } from './ui/input'
import { PersonRow } from './ui/list'
import { Modal, ModalActions, ModalLede, ModalSpacer, ModalTitle } from './ui/modal'
import { SearchField } from './ui/search-field'
import { Skeleton } from './ui/skeleton'

/**
 * Workspace → Groups: the named sets of members that folders are shared with
 * (shared/folders.ts). Admins make, rename and delete them and choose who is
 * in each; someone added or removed gains or loses what the group was given.
 */
export function WorkspaceGroups({ ws, onToast }: { ws: WorkspaceDetail; onToast: (message: string) => void }) {
  const t = useT()
  const admin = ws.role !== 'member'
  const [groups, setGroups] = useState<UserGroup[] | null>(null)
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null)
  const [deleting, setDeleting] = useState<UserGroup | null>(null)
  const [adding, setAdding] = useState<UserGroup | null>(null)
  // Escape closes the name field, and a browser may blur a field as it is removed: that blur must not save.
  const renameCancelled = useRef(false)

  useEffect(() => {
    let active = true
    api
      .listGroups(ws.id)
      .then((res) => active && setGroups(res.groups))
      .catch(() => active && setGroups([]))
    return () => {
      active = false
    }
  }, [ws.id])

  async function run<T>(work: () => Promise<T>, apply: (result: T) => void) {
    if (busy) return
    setBusy(true)
    try {
      apply(await work())
    } catch (caught) {
      onToast(errorMessage(caught, t('folders.groupFailed')))
    } finally {
      setBusy(false)
    }
  }

  const replace = (group: UserGroup) => setGroups((list) => list?.map((g) => (g.id === group.id ? group : g)) ?? null)

  function create() {
    const clean = name.trim()
    if (!clean) return
    void run(
      () => api.createGroup(ws.id, clean),
      (group) => {
        posthog.capture('group_created')
        setGroups((list) => [...(list ?? []), group].sort((a, b) => a.name.localeCompare(b.name)))
        setName('')
      },
    )
  }

  /** Saves the name being edited (Enter, or leaving the field); an empty or unchanged one just closes the field. */
  function rename() {
    const target = renaming
    if (!target || renameCancelled.current) return
    const clean = target.name.trim()
    if (!clean || clean === groups?.find((g) => g.id === target.id)?.name) {
      setRenaming(null)
      return
    }
    void run(
      () => api.renameGroup(ws.id, target.id, clean),
      (group) => {
        replace(group)
        setRenaming(null)
      },
    )
  }

  const memberName = (userId: string) => ws.members.find((m) => m.userId === userId)?.name ?? '…'

  return (
    <>
      <SettingsCard>
        <CardHeader>
          <CardTitle>{t('folders.groupsTitle')}</CardTitle>
          <CardDescription>{t('folders.groupsDescription')}</CardDescription>
        </CardHeader>
        {admin ? (
          <CardBody className="flex flex-col gap-2 sm:flex-row">
            <Input
              variant="well"
              className="flex-1 sm:max-w-[360px]"
              placeholder={t('folders.groupNamePlaceholder')}
              value={name}
              maxLength={80}
              disabled={busy}
              onChange={(event) => setName(event.target.value)}
              onKeyDown={(event) => event.key === 'Enter' && create()}
              aria-label={t('folders.groupNameAria')}
            />
            <Button variant="primary" disabled={busy || !name.trim()} onClick={create}>
              {t('folders.createGroup')}
            </Button>
          </CardBody>
        ) : (
          <CardBody>
            <p className="text-label text-ink-faint">{t('folders.groupsAdminsOnly')}</p>
          </CardBody>
        )}
      </SettingsCard>

      {groups === null ? (
        <Skeleton shape="card" className="mt-5 max-w-[1000px]" />
      ) : groups.length === 0 ? (
        <SettingsCard tone="dashed">
          <CardHeader>
            <CardTitle>{t('folders.noGroups')}</CardTitle>
            <CardDescription>{t('folders.noGroupsBody')}</CardDescription>
          </CardHeader>
        </SettingsCard>
      ) : (
        groups.map((group) => {
          return (
            <SettingsCard key={group.id}>
              <CardHeader className="flex flex-row items-center gap-2.5">
                <GroupIcon size="rail" className="text-ink-soft" aria-hidden />
                {renaming?.id === group.id ? (
                  <Input
                    variant="well"
                    className="max-w-[320px] flex-1"
                    autoFocus
                    value={renaming.name}
                    maxLength={80}
                    disabled={busy}
                    onChange={(event) => setRenaming({ id: group.id, name: event.target.value })}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') rename()
                      if (event.key === 'Escape') {
                        renameCancelled.current = true
                        setRenaming(null)
                      }
                    }}
                    onBlur={rename}
                    aria-label={t('folders.groupNameAria')}
                  />
                ) : (
                  <CardTitle className="min-w-0 flex-1 truncate">{group.name}</CardTitle>
                )}
                {admin && (
                  <>
                    <Button
                      size="sm"
                      disabled={busy}
                      aria-label={t('folders.addMembersAria', { name: group.name })}
                      onClick={() => setAdding(group)}
                    >
                      <PlusIcon size="rail" aria-hidden />
                      {t('folders.addMembers')}
                    </Button>
                    <IconButton
                      size="sm"
                      aria-label={t('folders.renameGroup')}
                      disabled={busy}
                      onClick={() => {
                        renameCancelled.current = false
                        setRenaming({ id: group.id, name: group.name })
                      }}
                    >
                      <EditIcon width={14} height={14} />
                    </IconButton>
                    <IconButton
                      variant="danger"
                      size="sm"
                      aria-label={t('folders.deleteGroup')}
                      disabled={busy}
                      onClick={() => setDeleting(group)}
                    >
                      <TrashIcon width={14} height={14} />
                    </IconButton>
                  </>
                )}
              </CardHeader>
              <CardBody className="flex flex-col gap-[2px]">
                {group.memberIds.length === 0 && <p className="text-label text-ink-faint">{t('folders.groupEmpty')}</p>}
                {group.memberIds.map((userId) => {
                  const member = ws.members.find((m) => m.userId === userId)
                  return (
                    <PersonRow
                      key={userId}
                      className="py-1.5"
                      avatar={<Avatar name={member?.name ?? '?'} image={member?.image} size={28} />}
                      name={member?.name ?? '…'}
                      detail={member?.email}
                      trailing={
                        admin ? (
                          <IconButton
                            variant="danger"
                            size="sm"
                            aria-label={t('folders.removeMember', { name: memberName(userId), group: group.name })}
                            disabled={busy}
                            onClick={() => void run(() => api.removeGroupMember(ws.id, group.id, userId), replace)}
                          >
                            <XIcon width={14} height={14} />
                          </IconButton>
                        ) : undefined
                      }
                    />
                  )
                })}
              </CardBody>
            </SettingsCard>
          )
        })
      )}

      {adding && (
        <AddGroupMembersModal
          ws={ws}
          group={adding}
          onClose={() => setAdding(null)}
          onAdded={(group) => {
            replace(group)
            setAdding(null)
          }}
        />
      )}

      <ConfirmDialog
        open={!!deleting}
        onOpenChange={(open) => !open && setDeleting(null)}
        title={t('folders.deleteGroupTitle', { name: deleting?.name ?? '' })}
        description={t('folders.deleteGroupDescription')}
        confirmLabel={t('folders.deleteGroup')}
        destructive
        onConfirm={() => {
          const target = deleting
          setDeleting(null)
          if (target)
            void run(
              () => api.deleteGroup(ws.id, target.id),
              () => setGroups((list) => list?.filter((g) => g.id !== target.id) ?? null),
            )
        }}
      />
    </>
  )
}

/** Matches a member by name or email, ignoring case. */
function matches(member: WorkspaceMember, query: string) {
  const needle = query.trim().toLowerCase()
  return !needle || member.name.toLowerCase().includes(needle) || member.email.toLowerCase().includes(needle)
}

/**
 * Picks workspace members who are not in `group` yet and adds them in one go.
 * People are added one request at a time; if one fails the modal stays open
 * with the error, and whoever was already added stays added.
 */
function AddGroupMembersModal({
  ws,
  group,
  onClose,
  onAdded,
}: {
  ws: WorkspaceDetail
  group: UserGroup
  onClose: () => void
  onAdded: (group: UserGroup) => void
}) {
  const t = useT()
  const [query, setQuery] = useState('')
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set())
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const outside = ws.members.filter((m) => !group.memberIds.includes(m.userId))
  const shown = outside.filter((m) => matches(m, query))

  function toggle(userId: string) {
    setPicked((current) => {
      const next = new Set(current)
      if (!next.delete(userId)) next.add(userId)
      return next
    })
  }

  async function add() {
    if (busy || picked.size === 0) return
    setBusy(true)
    setError(null)
    let latest = group
    try {
      for (const userId of picked) latest = await api.addGroupMember(ws.id, group.id, userId)
      posthog.capture('group_members_added', { count: picked.size })
      onAdded(latest)
    } catch (caught) {
      setError(errorMessage(caught, t('folders.groupFailed')))
      setPicked((current) => new Set([...current].filter((id) => !latest.memberIds.includes(id))))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal size="sm" onClose={onClose} showClose={!busy}>
      <ModalTitle className="min-w-0">{t('folders.addMembersTitle', { name: group.name })}</ModalTitle>
      <ModalLede>{t('folders.addMembersLede', { workspace: ws.name })}</ModalLede>
      {outside.length === 0 ? (
        <p className="mt-4 text-copy text-ink-soft">{t('folders.addMembersNone', { workspace: ws.name })}</p>
      ) : (
        <>
          <SearchField
            className="mt-4"
            autoFocus
            value={query}
            placeholder={t('folders.addMembersSearch')}
            aria-label={t('folders.addMembersSearch')}
            onChange={(event) => setQuery(event.target.value)}
          />
          <ul className="mt-3 flex max-h-[44vh] flex-col gap-[2px] overflow-y-auto">
            {shown.map((member) => (
              <li key={member.userId}>
                <label className="relative flex cursor-pointer items-center gap-3 rounded-row px-2 py-1.5 hover:bg-paper-deep">
                  <Checkbox
                    checked={picked.has(member.userId)}
                    disabled={busy}
                    onChange={() => toggle(member.userId)}
                    aria-label={member.name}
                  />
                  <PersonRow
                    className="flex-1"
                    avatar={<Avatar name={member.name} image={member.image} size={28} />}
                    name={member.name}
                    detail={member.email}
                  />
                </label>
              </li>
            ))}
            {shown.length === 0 && (
              <li className="px-2 py-1.5 text-label text-ink-faint">{t('folders.addMembersNoMatch', { query })}</li>
            )}
          </ul>
        </>
      )}
      {error && <p className="mt-2 text-label text-accent-ink">{error}</p>}
      <ModalActions>
        <ModalSpacer />
        <Button onClick={onClose} disabled={busy}>
          {t('common.cancel')}
        </Button>
        <Button variant="primary" disabled={busy || picked.size === 0} onClick={() => void add()}>
          {picked.size > 0 ? t('folders.addMembersConfirm', { count: picked.size }) : t('folders.add')}
        </Button>
      </ModalActions>
    </Modal>
  )
}
