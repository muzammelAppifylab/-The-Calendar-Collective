import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {Link} from '@tanstack/react-router';

import {NOTICE_LABELS, NOTICE_TOPICS, type NoticeChoices} from '../../lib/notice-choices';
import {bookingApi} from '../booking-api';
import {bookingSettingsQuery, noticeChoicesQuery, ownerSettingsQuery} from '../queries';
import {useMe} from '../shared';
import {Card, ErrorNote, LoadingBlock, Notice, Switch, useToast} from '../ui';

/** The owner signs in from the dashboard, so their account holds no address: until one is written down, nothing can reach them. */
function NoAddress() {
  const isOwner = Boolean(useMe().data?.viewer.platformOwner);
  const own = useQuery({...ownerSettingsQuery, enabled: isOwner});
  const site = useQuery({...bookingSettingsQuery, enabled: isOwner});
  if (!own.data || !site.data || own.data.ownerEmail || site.data.settings.contactEmail) return null;
  return (
    <Notice tone="warning" title="There is no address to send these to yet">
      Until you add yours, no booking, request or refund email reaches you. <Link to="/settings" search={{tab: 'general'}}>Add your email</Link>
    </Notice>
  );
}

/** Your account › Emails: what I want to hear of. Each switch applies at once. */
export function EmailChoices() {
  const queryClient = useQueryClient();
  const toast = useToast();
  const query = useQuery(noticeChoicesQuery);
  const save = useMutation({
    mutationFn: (body: Partial<NoticeChoices> & {news?: boolean}) => bookingApi.saveNoticeChoices(body),
    onSuccess: data => queryClient.setQueryData(noticeChoicesQuery.queryKey, data),
    onError: error => toast.danger(error.message),
  });
  if (query.error || !query.data) return <Card title="Emails">{query.error ? <ErrorNote error={query.error} /> : <LoadingBlock rows={4} />}</Card>;
  const {choices, ratings, news} = query.data;
  const saving = (key: string) => save.isPending && save.variables !== undefined && key in save.variables;
  return (
    <>
      {choices && (
        <Card title="Emails about your bookings" description="These always reach you: a booking handed to you or to somebody else, a new address, phone number or joining link, and a refund that is owed.">
          <div className="form-stack">
            <NoAddress />
            {([...NOTICE_TOPICS, 'monthly'] as const).filter(key => key !== 'lowRating' || ratings).map(key => (
              <Switch key={key} label={NOTICE_LABELS[key].title} description={NOTICE_LABELS[key].description} checked={choices[key]} pending={saving(key)} onChange={on => save.mutate({[key]: on})} />
            ))}
          </div>
        </Card>
      )}
      {news && (
        <Card title="News">
          <Switch label="News emails" description={news.text} checked={news.on} pending={saving('news')} onChange={on => save.mutate({news: on})} />
        </Card>
      )}
    </>
  );
}
