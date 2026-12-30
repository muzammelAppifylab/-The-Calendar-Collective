import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query';

import {NOTICE_LABELS, NOTICE_TOPICS, type NoticeChoices} from '../../lib/notice-choices';
import {bookingApi} from '../booking-api';
import {noticeChoicesQuery} from '../queries';
import {Card, ErrorNote, LoadingBlock, Switch, useToast} from '../ui';

/** Your account › Emails: what I want to hear of. Each switch applies at once. */
export function EmailChoices() {
  const queryClient = useQueryClient();
  const toast = useToast();
  const query = useQuery(noticeChoicesQuery);
  const save = useMutation({
    mutationFn: (body: Partial<NoticeChoices> & {news?: boolean}) => bookingApi.saveNoticeChoices(body),
    onSuccess: (data, sent) => {
      queryClient.setQueryData(noticeChoicesQuery.queryKey, data);
      toast.success(Object.values(sent)[0] ? 'Turned on.' : 'Turned off.');
    },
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
