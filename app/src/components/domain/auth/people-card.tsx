import { UsersRoleEnum } from '@/__generated__/graphql';
import { CardLayout } from '@/components/card-layout';
import { ConfirmButton } from '@/components/confirm-button';
import { List } from '@/components/list';
import { ListItem } from '@/components/list-item';
import { LoadError } from '@/components/load-state';
import { Trash2 } from '@/components/ui/icons';
import { Switch } from '@/components/ui/switch';
import { useDeleteUser, useMe, usePeople, useSetUserRole } from '@/lib/queries';
import { useToasts } from '@/lib/toast';

/** What deleting someone else's account does. */
const DELETE_THEIRS =
  "Their sessions and API keys stop working now. This can't be undone. If they sign in through a provider, remove them there first, or they can sign in again and get a new account.";
/** What deleting the account you are signed in with does. */
const DELETE_YOURS = "This signs you out everywhere, and your API keys stop working now. This can't be undone.";

/** The People card of Settings: everyone who has an account, whether each is an admin, and a button that deletes one. */
export function PeopleCard() {
  const toasts = useToasts();
  const query = usePeople();
  const me = useMe();
  const setRole = useSetUserRole();
  const deleteUser = useDeleteUser();
  const isChanging = setRole.isPending || deleteUser.isPending;

  return (
    <CardLayout
      level={2}
      title="People"
      description="Everyone who has signed in. An admin installs and edits servers, which runs commands on this machine, and manages settings, providers and people. Anyone else uses what is there."
      loading={query.isPending}
      contentSlot={
        <>
          {query.isError && <LoadError error={query.error} onRetry={() => query.refetch()} what="people" />}
          {query.isSuccess && (
            <List
              contentSlot={query.data.map(({ id, name, email, role }) => {
                const label = name || email;
                const isYou = id === me.data?.id;
                return (
                  <ListItem
                    key={id}
                    title={label}
                    description={email}
                    meta={role === UsersRoleEnum.Admin ? 'Admin' : 'User'}
                    actionSlot={
                      <>
                        <Switch
                          checked={role === UsersRoleEnum.Admin}
                          disabled={isChanging}
                          aria-label={`Admin: ${label}`}
                          onCheckedChange={(isAdmin) =>
                            setRole.mutate(
                              { userId: id, role: isAdmin ? UsersRoleEnum.Admin : UsersRoleEnum.User },
                              toasts.outcome(`${label} is ${isAdmin ? 'an admin' : 'a user'} now`),
                            )
                          }
                        />
                        <ConfirmButton
                          size="icon-sm"
                          disabled={isChanging}
                          aria-label={`Delete ${label}`}
                          title={isYou ? 'Delete your own account?' : `Delete ${label}?`}
                          description={isYou ? DELETE_YOURS : DELETE_THEIRS}
                          confirmLabel="Delete account"
                          onConfirm={() => deleteUser.mutate(id, toasts.outcome(`Deleted ${label}`))}
                          iconSlot={<Trash2 className="text-negative" />}
                        />
                      </>
                    }
                  />
                );
              })}
            />
          )}
        </>
      }
    />
  );
}
