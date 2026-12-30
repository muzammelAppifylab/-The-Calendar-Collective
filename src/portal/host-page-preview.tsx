import {durationsText, type HostPageLook, type HostProfileAdmin, locationIcon, locationsText, websiteName} from '../lib/booking';
import {accentClass} from '../lib/booking-page';
import {initials} from '../lib/format';
import {Icon} from './ui';

/** What the form says now, before it is saved. */
export type PreviewPage = HostPageLook & Pick<HostProfileAdmin, 'name' | 'headline' | 'bio' | 'website' | 'services' | 'pageOn'> & {photoUrl: string | null};

/** A host's page as clients will see it (`src/pages/u/[slug].astro`, the same classes), with nothing to press. */
export function HostPagePreview({page}: {page: PreviewPage}) {
  const shown = page.services.filter(s => !s.hidden);
  const bio = page.bio.split(/\n\s*\n/).map(p => p.trim()).filter(Boolean);
  return (
    <div className={`host-preview ${accentClass(page.accent) ?? ''}`} data-off={page.pageOn ? undefined : ''}>
      <div className="host-panel" data-layout={page.layout} data-border={page.border} data-corners={page.corners}>
        <div className="host-head">
          {page.photoUrl ? <img className="host-photo" src={page.photoUrl} alt="" /> : <span className="bk-avatar">{initials(page.name || 'Host')}</span>}
          <div>
            <p className="host-name">{page.name}</p>
            {page.headline && <p className="host-headline">{page.headline}</p>}
            {shown.length > 0 && (
              <p className="host-zone">
                <Icon name="globe" size={14} /> Times shown in your own time zone when you book
              </p>
            )}
          </div>
        </div>
        {bio.length > 0 && (
          <div className="host-bio">
            {bio.map((p, i) => (
              <p key={i}>{p}</p>
            ))}
          </div>
        )}
        {page.website && (
          <p className="host-site">
            <Icon name="globe" size={14} /> {websiteName(page.website)}
          </p>
        )}
        {shown.length === 0 ? (
          <p className="host-empty">Nothing to book here right now. Check back soon.</p>
        ) : (
          <ul className="host-list">
            {shown.map(s => (
              <li key={s.id} className={s.tag ? `host-item tag-${s.tag}` : 'host-item'}>
                <span className="host-link">
                  <span className="host-item-head">
                    <span className="host-item-name">
                      <span className="type-dot" aria-hidden="true" />
                      <span className="host-item-title">{s.title}</span>
                    </span>
                    <span className="type-chip">{s.capacity > 1 ? 'Group session' : 'One-to-one'}</span>
                    {!s.paused && (
                      <span className="host-item-go">
                        Book <Icon name="arrow-right" size={14} />
                      </span>
                    )}
                  </span>
                  <span className="host-item-facts">
                    <span>
                      <Icon name="clock" size={14} /> {durationsText(s.durationOptions)}
                    </span>
                    <span>
                      <Icon name={s.locationKinds.length === 1 ? locationIcon(s.locationKinds[0]!) : 'map-pin'} size={14} /> {locationsText(s.locationKinds)}
                    </span>
                    {page.showPrice && <span>{s.free ? 'Free' : 'Paid'}</span>}
                    {s.membersOnly && <span className="host-item-flag">Members</span>}
                    {s.paused && <span className="host-item-flag">Not taking bookings right now</span>}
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
