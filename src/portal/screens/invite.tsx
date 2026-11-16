import {useMutation, useQueryClient} from '@tanstack/react-query';
import {Link} from '@tanstack/react-router';
import {useState} from 'react';

import {api, read} from '../api';
import {Button, buttonClass, Card, EmptyState, Notice} from '../ui';

/**
 * `/dashboard/invite#<token>`: take the role an invitation names. The token is in the fragment (it
 * never reaches a server log) and nothing happens until the person presses the button; the server
 * checks the token against the signed-in, verified account's own address.
 */
export function Invite() {
  const queryClient = useQueryClient();
  const [token] = useState(() => (typeof window === 'undefined' ? '' : window.location.hash.slice(1)));
  const accept = useMutation({
    mutationFn: () => read<{role: {slug: string; name: string}}>(api['role-access'].invites.accept.$post({json: {token}})),
    onSuccess: async () => {
      // The link is single use: drop it from the address bar and refresh what the account may see.
      window.history.replaceState(window.history.state, '', window.location.pathname);
      await queryClient.invalidateQueries();
    },
  });

  return (
    <div className="app-page app-page-narrow">
      <Card title="Role invitation">
        {accept.isSuccess ? (
          <EmptyState
            icon="check-circle"
            title={`You now have the “${accept.data.role.name}” role`}
            action={
              <Link to="/" className={buttonClass()}>
                Go to the overview
              </Link>
            }>
            What it allows shows up in the menu on your next page.
          </EmptyState>
        ) : !token ? (
          <Notice tone="warning" title="This link is incomplete">
            Open the full invitation link you were sent, or ask for a new one.
          </Notice>
        ) : (
          <div className="form-stack">
            <p>You have been invited to join a role on this site. Accept it with the account you are signed in to.</p>
            {accept.error && (
              <Notice tone="danger" title="Could not accept">
                {accept.error.message}
              </Notice>
            )}
            <div>
              <Button icon="check-circle" pending={accept.isPending} pendingLabel="Accepting…" onClick={() => accept.mutate()}>
                Accept invitation
              </Button>
            </div>
          </div>
        )}
      </Card>
    </div>
  );
}
