import { UsersRoleEnum } from '@/__generated__/graphql';
import { CardLayout } from '@/components/card-layout';
import { List } from '@/components/list';
import { ListItem } from '@/components/list-item';
import { LoadError } from '@/components/load-state';
import { Switch } from '@/components/ui/switch';
import { usePeople, useSetUserRole } from '@/lib/queries';
import { useToasts } from '@/lib/toast';

/**
 * The People card of Settings: everyone who has an account, and whether each is an admin.
 *
 * @returns The card.
 */
export function PeopleCard() {
  const toasts = useToasts();
  const query = usePeople();
  const setRole = useSetUserRole();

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
              contentSlot={query.data.map(({ id, name, email, role }) => (
                <ListItem
                  key={id}
                  title={name || email}
                  description={email}
                  meta={role === UsersRoleEnum.Admin ? 'Admin' : 'User'}
                  actionSlot={
                    <Switch
                      checked={role === UsersRoleEnum.Admin}
                      disabled={setRole.isPending}
                      aria-label={`Admin: ${name || email}`}
                      onCheckedChange={(isAdmin) =>
                        setRole.mutate(
                          { userId: id, role: isAdmin ? UsersRoleEnum.Admin : UsersRoleEnum.User },
                          {
                            onSuccess: () =>
                              toasts.success(`${name || email} is ${isAdmin ? 'an admin' : 'a user'} now`),
                            onError: toasts.apiError,
                          },
                        )
                      }
                    />
                  }
                />
              ))}
            />
          )}
        </>
      }
    />
  );
}
