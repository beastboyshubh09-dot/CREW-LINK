import { Link, useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { workersApi } from '../../api/workers';
import { ErrorState, LoadingRows } from '../../components/ui/ResourceStates';

export default function AvailableJobDetail() {
  const { jobId } = useParams();
  const { data: job, isLoading, isError, error, refetch } = useQuery({
    queryKey: ['worker-available-job', jobId],
    queryFn: () => workersApi.availableJob(jobId)
  });

  if (isLoading) return <LoadingRows/>;
  if (isError) return <ErrorState error={error} title="Could not load job details." onRetry={refetch}/>;
  if (!job) return <div className="py-16 text-center"><h1 className="font-display text-2xl font-extrabold">Job not available</h1><Link to="/app/worker/jobs" className="mt-3 inline-block font-bold text-forest-700">Back to available jobs</Link></div>;

  return (
    <div className="mx-auto max-w-3xl">
      <Link to="/app/worker/jobs" className="text-sm font-bold text-forest-700">← Available jobs</Link>
      <section className="mt-5 rounded-xl border border-slate-100 bg-white p-5 sm:p-7">
        <p className="text-xs font-bold uppercase tracking-widest text-forest-700">{job.jobCode} · {job.category}</p>
        <h1 className="mt-2 font-display text-3xl font-extrabold">{job.title}</h1>
        <p className="mt-4 whitespace-pre-wrap text-sm leading-6 text-slate-600">{job.description || 'No additional details provided.'}</p>
        <dl className="mt-6 grid gap-4 border-t border-slate-100 pt-5 sm:grid-cols-2">
          <div><dt className="text-xs font-bold text-slate-400">AREA</dt><dd className="mt-1 font-semibold">{job.locationArea || 'Area details unavailable'}</dd></div>
          <div><dt className="text-xs font-bold text-slate-400">SCHEDULE</dt><dd className="mt-1 font-semibold">{new Date(job.scheduledAt).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })}</dd></div>
          <div><dt className="text-xs font-bold text-slate-400">DURATION</dt><dd className="mt-1 font-semibold">{job.durationHours} hours</dd></div>
          <div><dt className="text-xs font-bold text-slate-400">CREW ALLOCATED</dt><dd className="mt-1 font-semibold">{job.workersAllocated} of {job.workersNeeded}</dd></div>
          <div><dt className="text-xs font-bold text-slate-400">OPEN POSITIONS</dt><dd className="mt-1 font-semibold">{job.openPositions}</dd></div>
          <div><dt className="text-xs font-bold text-slate-400">ESTIMATED PAY</dt><dd className="mt-1 font-semibold">~₹{job.estimatedPay.toLocaleString('en-IN')} per worker</dd></div>
        </dl>
        <p className="mt-6 rounded-lg bg-slate-50 p-4 text-sm leading-6 text-slate-600">
          The exact work location and customer contact details are shared only with workers invited to the job. Verification is required before accepting an invitation or starting work.
        </p>
      </section>
    </div>
  );
}
