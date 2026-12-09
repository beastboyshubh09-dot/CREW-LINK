import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { workersApi } from '../../api/workers';
import { EmptyState, ErrorState, LoadingRows } from '../../components/ui/ResourceStates';
import { useAuth } from '../../context/AuthContext';

function formatSchedule(value) {
  return new Date(value).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' });
}

export function AvailableJobCard({ job }) {
  return (
    <article className="rounded-xl border border-slate-100 bg-white p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-[11px] font-bold uppercase tracking-widest text-forest-700">{job.jobCode}</p>
          <h2 className="mt-1 font-display text-lg font-extrabold">{job.title}</h2>
          <p className="mt-1 text-sm text-slate-500">{job.category}</p>
        </div>
        <span className="rounded-lg bg-forest-50 px-3 py-1.5 font-display font-extrabold text-forest-700">
          ~₹{job.estimatedPay.toLocaleString('en-IN')} / worker
        </span>
      </div>
      <p className="mt-4 line-clamp-3 text-sm leading-6 text-slate-600">{job.description || 'No additional details provided.'}</p>
      <div className="mt-4 grid grid-cols-2 gap-3 border-y border-slate-100 py-3 text-xs sm:grid-cols-4">
        <div><p className="text-slate-400">AREA</p><p className="mt-1 font-bold">{job.locationArea || 'Area details unavailable'}</p></div>
        <div><p className="text-slate-400">WHEN</p><p className="mt-1 font-bold">{formatSchedule(job.scheduledAt)}</p></div>
        <div><p className="text-slate-400">CREW</p><p className="mt-1 font-bold">{job.workersAllocated} / {job.workersNeeded}</p></div>
        <div><p className="text-slate-400">OPEN SPOTS</p><p className="mt-1 font-bold">{job.openPositions}</p></div>
      </div>
      <Link to={`/app/worker/jobs/${job.id}`} className="mt-4 inline-block text-sm font-bold text-forest-700">
        View job details →
      </Link>
    </article>
  );
}

export default function AvailableJobs() {
  const { user } = useAuth();
  const { data = [], isLoading, isError, error, refetch } = useQuery({
    queryKey: ['worker-available-jobs', user?.id],
    queryFn: workersApi.availableJobs,
    enabled: Boolean(user?.id),
    refetchOnMount: 'always'
  });

  return (
    <div>
      <p className="text-xs font-bold uppercase tracking-widest text-forest-700">WORKER</p>
      <h1 className="mt-2 font-display text-3xl font-extrabold">Available jobs</h1>
      <p className="mt-2 text-sm text-slate-500">Browse customer-posted jobs open for crew members. Verification is not required to browse.</p>
      <div className="mt-6 grid gap-3 lg:grid-cols-2">
        {isLoading ? <LoadingRows/> : isError ? <ErrorState error={error} title="Could not load available jobs." onRetry={refetch}/> : data.length
          ? data.map((job) => <AvailableJobCard key={job.id} job={job}/>)
          : <div className="lg:col-span-2"><EmptyState title="No jobs available right now" detail="Check back soon for customer-posted work."/></div>}
      </div>
    </div>
  );
}
