import {useMutation, useQueryClient} from '@tanstack/react-query';
import {Link} from '@tanstack/react-router';
import {useState} from 'react';

import {api, read} from '../api';
import {INVITE_KEY} from '../../lib/invite';
import {logout} from '../../platform/browser';
import {useMe} from '../shared';
import {Button, buttonClass, Card, EmptyState, Notice} from '../ui';

/**
 * The token, from the link; or kept in this tab by the sign-in prompt (`src/pages/dashboard/[...path].astro`), because
 * the part after `#` is lost on the way through signing in. Kept until it is used or the tab closes.
 */
function inviteToken(): string {
  if (typeof window === 'undefined') return '';
  const token = window.location.hash.slice(1);
  try {
    if (token) window.sessionStorage.setItem(INVITE_KEY, token);
    return token || (window.sessionStorage.getItem(INVITE_KEY) ?? '');
  } catch {
    // Storage is off in this browser: the link alone.
    return token;
  }
}

function forgetInvite() {
  try {
    window.sessionStorage.removeItem(INVITE_KEY);
  } catch {
    // Nothing was kept.
  }
}

/**
 * `/dashboard/invite#<token>`: take the role an invitation names. The token is in the fragment (it
 * never reaches a server log) and nothing happens until the person presses the button; the server
 * checks the token against the signed-in, verified account's own address.
 */
export function Invite() {
  const queryClient = useQueryClient();
  const [token] = useState(inviteToken);
  const email = useMe().data?.viewer.email;
  const [leaving, setLeaving] = useState(false);
  const accept = useMutation({
    mutationFn: () => read<{role: {slug: string; name: string}}>(api['role-access'].invites.accept.$post({json: {token}})),
    onSuccess: async () => {
      // The link is single use: drop it from the address bar and refresh what the account may see.
      window.history.replaceState(window.history.state, '', window.location.pathname);
      forgetInvite();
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
          <Notice title="Open your invitation link again">
            You are signed in now. Open the link you were sent once more to accept it. If it doesn’t work, ask for a new one.
          </Notice>
        ) : (
          <div className="form-stack">
            <p>
              You have been invited to join the team on this site. {email ? <>You are signed in as <strong>{email}</strong>: that must be the address the invitation was made for.</> : 'Accept with the account the invitation was made for.'}
            </p>
            {accept.error && (
              <Notice tone="danger" title="Could not accept">
                {accept.error.message}
              </Notice>
            )}
            <div className="form-actions">
              <Button icon="check-circle" pending={accept.isPending} pendingLabel="Accepting…" onClick={() => accept.mutate()}>
                Accept invitation
              </Button>
              {/* The page comes back signed out, with the invitation kept, and offers to sign in. */}
              <Button
                variant="secondary"
                icon="log-out"
                pending={leaving}
                pendingLabel="Signing out…"
                disabled={accept.isPending}
                onClick={() => {
                  setLeaving(true);
                  void logout();
                }}>
                Use another account
              </Button>
            </div>
          </div>
        )}
      </Card>
    </div>
  );
}
