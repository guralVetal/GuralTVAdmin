import { Alert, Button } from 'antd';
import { useNavigate } from 'react-router-dom';
import { useGithubStatus } from '../hooks/queries';

/** Reminds the admin that edits live in the working copy until published. */
export function PendingBanner() {
  const { data } = useGithubStatus();
  const nav = useNavigate();
  if (!data?.loaded) {
    if (!data) return null;
    return <Alert type="error" showIcon className="page-alert" message="Catalog not loaded from GitHub" description={data.loadError ?? data.remoteError ?? 'Check the GitHub configuration.'} />;
  }
  const items: JSX.Element[] = [];
  if (data.behind) {
    items.push(
      <Alert key="behind" type="warning" showIcon className="page-alert" message="The GitHub catalog has new commits" description="Refresh to load them before publishing. Your unpublished changes will be re-applied." action={<Button size="small" onClick={() => nav('/publishing')}>Review</Button>} />,
    );
  }
  if (data.pending?.changed) {
    items.push(
      <Alert key="pending" type="info" showIcon className="page-alert" message={`${data.pending.count} unpublished change(s) in the working copy`} description={`Affected files: ${data.pending.files.join(', ')}. The Android app sees them only after publishing.`} action={<Button size="small" type="primary" onClick={() => nav('/publishing')}>Preview & publish</Button>} />,
    );
  }
  return <>{items}</>;
}
