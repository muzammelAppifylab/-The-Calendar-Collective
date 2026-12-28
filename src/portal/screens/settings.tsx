import {useQuery} from '@tanstack/react-query';
import {Link} from '@tanstack/react-router';

import {extrasQuery} from '../queries';
import {settingsFor} from '../settings-nav';
import {useMe} from '../shared';
import {Card, EmptyState, ErrorNote, Icon, LoadingBlock, PageHeader} from '../ui';
import {MoreTools} from './more-tools';
import {PayChoice} from './pay-choice';

/** `/dashboard/settings`: every screen somebody sets once and seldom opens again, in a few groups, then the tools to turn on. */
export function Settings() {
  const me = useMe();
  const extras = useQuery(extrasQuery);
  const abilities = me.data?.abilities;
  const groups = settingsFor(abilities, extras.data?.on);
  const pay = Boolean(abilities?.managePayments || abilities?.seePayments);
  const tools = Boolean(abilities?.manageBookingSettings || abilities?.seeSetup);
  return (
    <div className="app-page app-page-narrow screen-settings">
      <PageHeader title="Settings" description="Emails, your page, your team and the rest." />
      {me.error && !abilities ? (
        <ErrorNote error={me.error} />
      ) : !abilities ? (
        <LoadingBlock rows={6} />
      ) : !groups.length && !pay && !tools ? (
        <EmptyState icon="settings" title="Nothing here for your role">
          Ask whoever manages this site.
        </EmptyState>
      ) : (
        groups.map(group => (
          <Card key={group.title} title={group.title} flush>
            <ul className="list">
              {group.items.map(item => (
                <li key={item.to} className="list-row checklist-row">
                  <Link className="checklist-link" to={item.to}>
                    <span className="list-row-icon">
                      <Icon name={item.icon} size={16} />
                    </span>
                    <span className="list-row-text">
                      <span className="list-row-title">{item.label}</span>
                      <span className="list-row-sub">{item.detail}</span>
                    </span>
                    <Icon name="chevron-right" size={16} className="muted" />
                  </Link>
                </li>
              ))}
            </ul>
          </Card>
        ))
      )}
      {pay && <PayChoice />}
      {tools && <MoreTools readOnly={!abilities?.manageBookingSettings} />}
    </div>
  );
}
