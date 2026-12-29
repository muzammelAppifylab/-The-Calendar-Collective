import {durationsText, type HostPageLook, type HostProfileAdmin, locationsText, websiteName} from '../lib/booking';
import {accentClass} from '../lib/booking-page';
import {initials} from '../lib/format';
import {Icon} from './ui';

/** What the form says now, before it is saved. */
export type PreviewPage = HostPageLook & Pick<HostProfileAdmin, 'name' | 'headline' | 'bio' | 'website' | 'services' | 'pageOn'> & {photoUrl: string | null};

/** A host's page as clients will see it (`src/pages/u/[slug].astro`, the same classes), with nothing to press. */
export function HostPagePreview({page}: {page: PreviewPage}) {
  const shown = page.services.filter(s => !s.hidden);
  return (
    <div className={`host-preview ${accentClass(page.accent) ?? ''}`} data-off={page.pageOn ? undefined : ''}>
      <div className="host-panel" data-layout={page.layout} data-border={page.border} data-corners={page.corners}>
        <div className="host-head">
          {page.photoUrl ? <img className="host-photo" src={page.photoUrl} alt="" /> : <span className="bk-avatar">{initials(page.name || 'Host')}</span>}
          <div>
            <p className="host-name">{page.name}</p>
            {page.headline && <p className="host-headline">{page.headline}</p>}
          </div>
        </div>
        {page.bio && (
          <div className="host-bio">
            <p>{page.bio}</p>
          </div>
        )}
        {page.website && (
          <p className="host-site">
            <Icon name="globe" size={14} /> {websiteName(page.website)}
          </p>
        )}
        {shown.length === 0 ? (
          <p className="host-empty">No services on the page.</p>
        ) : (
          <ul className="host-list">
            {shown.map(s => (
              <li key={s.id} className={s.tag ? `host-item tag-${s.tag}` : 'host-item'}>
                <span className="host-link">
                  <span className="host-item-title">{s.title}</span>
                  <span className="host-item-facts">
                    <span>{durationsText(s.durationOptions)}</span>
                    <span>{locationsText(s.locationKinds)}</span>
                    {page.showPrice && <span>{s.free ? 'Free' : 'Paid'}</span>}
                  </span>
                  {page.showDetails && s.description && <span className="host-item-desc">{s.description}</span>}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
