import { getSupabaseClient } from '../lib/supabase.js';
import { extractCoordinates } from '../utils/location.js';

async function getWorkerId(client) {
  const { data, error } = await client.auth.getUser();
  if (error) throw error;
  if (!data.user) throw new Error('Sign in to access your worker account.');
  return data.user.id;
}

async function getAssignments(client, workerId) {
  const { data, error } = await client
    .from('job_assignments')
    .select('id,worker_pay,status,assigned_at,completed_at,job:jobs(job_code,category_name,scheduled_date)')
    .eq('worker_id', workerId)
    .order('assigned_at', { ascending: false });
  if (error) throw error;
  return data;
}

function mapLocation(value) {
  if (value?.type === 'Point' && Array.isArray(value.coordinates)) {
    return { lat: Number(value.coordinates[1]), lng: Number(value.coordinates[0]) };
  }
  return extractCoordinates(value);
}

function earningsSummary(assignments) {
  const today = new Date().toISOString().slice(0, 10);
  const weekStart = new Date();
  weekStart.setHours(0, 0, 0, 0);
  weekStart.setDate(weekStart.getDate() - 6);

  const completed = assignments.filter((assignment) => assignment.status === 'completed');
  const pending = assignments.filter((assignment) => ['assigned', 'checked_in', 'in_progress'].includes(assignment.status));
  const completedThisWeek = completed.filter((assignment) => new Date(assignment.completed_at || assignment.assigned_at) >= weekStart);

  return {
    earningsToday: completed
      .filter((assignment) => (assignment.completed_at || assignment.assigned_at)?.slice(0, 10) === today)
      .reduce((sum, assignment) => sum + Number(assignment.worker_pay), 0),
    earningsWeek: completedThisWeek.reduce((sum, assignment) => sum + Number(assignment.worker_pay), 0),
    jobsThisWeek: completedThisWeek.length,
    total: completed.reduce((sum, assignment) => sum + Number(assignment.worker_pay), 0),
    pending: pending.reduce((sum, assignment) => sum + Number(assignment.worker_pay), 0),
    history: assignments.slice(0, 20).map((assignment) => ({
      id: assignment.job?.job_code || assignment.id,
      task: assignment.job?.category_name || 'CrewLink job',
      date: assignment.job?.scheduled_date
        ? new Date(`${assignment.job.scheduled_date}T00:00:00`).toLocaleDateString('en-IN')
        : new Date(assignment.assigned_at).toLocaleDateString('en-IN'),
      amount: Number(assignment.worker_pay),
      status: assignment.status
    }))
  };
}

function assignmentStatusToUi(status) {
  return {
    checked_in: 'arrived',
    in_progress: 'in progress'
  }[status] || status;
}

export const workersApi = {
  async dashboard() {
    const client = getSupabaseClient();
    const workerId = await getWorkerId(client);
    const [profileResult, invitationsResult, assignments] = await Promise.all([
      client.from('worker_profiles').select('*').eq('user_id', workerId).single(),
      client.from('job_invitations')
        .select('*, job:jobs(*)')
        .eq('worker_id', workerId)
        .eq('status', 'pending')
        .order('created_at', { ascending: false }),
      getAssignments(client, workerId)
    ]);
    if (profileResult.error) throw profileResult.error;
    if (invitationsResult.error) throw invitationsResult.error;

    const profile = profileResult.data;
    const earnings = earningsSummary(assignments);
    return {
      earningsToday: earnings.earningsToday,
      earningsWeek: earnings.earningsWeek,
      jobsThisWeek: earnings.jobsThisWeek,
      rating: Number(profile.rating),
      verification: profile.verification_status,
      online: profile.availability_status === 'available',
      locationSharingEnabled: profile.location_sharing_enabled,
      location: mapLocation(profile.location),
      requests: invitationsResult.data.map((invitation) => ({
        id: invitation.id,
        jobId: invitation.job?.job_code || invitation.job_id,
        type: invitation.job?.category_name || 'Manual Task',
        distance: invitation.distance_km,
        duration: invitation.job?.duration_hours,
        pay: Number(invitation.offered_pay),
        address: invitation.job?.location_address || 'Address provided on acceptance',
        expiresAt: new Date(invitation.expires_at).getTime()
      }))
    };
  },

  async setAvailability(online, location) {
    const client = getSupabaseClient();
    const workerId = await getWorkerId(client);
    const updatePayload = {
      availability_status: online ? 'available' : 'offline',
      location_sharing_enabled: online,
      updated_at: new Date().toISOString()
    };
    if (location) {
      const coords = extractCoordinates(location);
      if (coords) {
        updatePayload.location = `POINT(${coords.lng} ${coords.lat})`;
        updatePayload.last_location_update = new Date().toISOString();
      }
    }

    const { data, error } = await client.from('worker_profiles').update(updatePayload).eq('user_id', workerId).select('user_id').maybeSingle();
    if (error) throw error;
    if (!data) throw new Error('Worker profile was not found or could not be updated.');
    return { online, location_sharing_enabled: online, location };
  },

  async setLocationSharing(enabled, location) {
    const client = getSupabaseClient();
    const workerId = await getWorkerId(client);
    const updatePayload = {
      location_sharing_enabled: enabled,
      availability_status: enabled ? 'available' : 'offline',
      updated_at: new Date().toISOString()
    };
    if (location) {
      const coords = extractCoordinates(location);
      if (coords) {
        updatePayload.location = `POINT(${coords.lng} ${coords.lat})`;
        updatePayload.last_location_update = new Date().toISOString();
      }
    }

    const { data, error } = await client.from('worker_profiles').update(updatePayload).eq('user_id', workerId).select('user_id').maybeSingle();
    if (error) throw error;
    if (!data) throw new Error('Worker profile was not found or could not be updated.');
    return { enabled, location };
  },

  async updateLocation(location) {
    const coords = extractCoordinates(location);
    if (!coords) return { updated: false };

    const client = getSupabaseClient();
    const workerId = await getWorkerId(client);
    const now = new Date().toISOString();
    const { data, error } = await client
      .from('worker_profiles')
      .update({
        location: `POINT(${coords.lng} ${coords.lat})`,
        last_location_update: now,
        updated_at: now
      })
      .eq('user_id', workerId)
      .eq('location_sharing_enabled', true)
      .select('user_id')
      .maybeSingle();
    if (error) throw error;
    return { updated: Boolean(data), last_location_update: data ? now : null };
  },

  async nearby(location, radiusKm = 15, skills = []) {
    const targetCoords = extractCoordinates(location);
    if (!targetCoords) return [];

    const { data, error } = await getSupabaseClient().rpc('find_eligible_workers', {
      p_lat: targetCoords.lat,
      p_lng: targetCoords.lng,
      p_radius_km: radiusKm,
      p_category_name: skills[0] || null,
      p_scheduled_date: new Date().toISOString().split('T')[0],
      p_limit: 25
    });
    if (error) throw error;

    return (data || []).map((worker) => ({
      id: worker.worker_id,
      name: worker.full_name,
      phone: worker.phone,
      rating: Number(worker.rating),
      jobs: worker.completed_jobs,
      skills: worker.skills,
      availability_status: 'available',
      location: { lat: Number(worker.lat), lng: Number(worker.lng) },
      distance_km: Number(worker.distance_km),
      is_crew_leader: worker.is_crew_leader
    }));
  },

  async requests() {
    return this.dashboard().then((result) => result.requests);
  },

  async activeJob() {
    const client = getSupabaseClient();
    const workerId = await getWorkerId(client);
    const { data: assignment, error } = await client
      .from('job_assignments')
      .select('*, job:jobs(*)')
      .eq('worker_id', workerId)
      .in('status', ['assigned', 'checked_in', 'in_progress'])
      .order('assigned_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error) throw error;
    if (!assignment?.job) return null;

    const job = assignment.job;
    return {
      id: job.id,
      jobCode: job.job_code,
      type: job.category_name,
      title: job.title,
      description: job.description,
      date: `${job.scheduled_date}T${job.scheduled_time}`,
      location: {
        lat: Number(job.location_lat),
        lng: Number(job.location_lng),
        address: job.location_address
      },
      status: assignmentStatusToUi(assignment.status),
      pay: Number(assignment.worker_pay),
      workerStatus: assignment.status
    };
  },

  async respond(requestId, decision) {
    const client = getSupabaseClient();
    const workerId = await getWorkerId(client);
    const { data, error } = await client
      .from('job_invitations')
      .update({
        status: decision === 'accept' ? 'accepted' : 'declined',
        responded_at: new Date().toISOString()
      })
      .eq('id', requestId)
      .eq('worker_id', workerId)
      .eq('status', 'pending')
      .select('id')
      .maybeSingle();
    if (error) throw error;
    if (!data) throw new Error('This request has expired or is no longer available.');
    return { success: true, decision };
  },

  async updateJob(jobId, status) {
    const client = getSupabaseClient();
    const workerId = await getWorkerId(client);
    const databaseStatus = {
      arrived: 'checked_in',
      'in progress': 'in_progress'
    }[status] || status;
    const update = { status: databaseStatus };
    if (status === 'arrived') update.checked_in_at = new Date().toISOString();
    if (status === 'completed') update.completed_at = new Date().toISOString();

    const { data, error } = await client
      .from('job_assignments')
      .update(update)
      .eq('job_id', jobId)
      .eq('worker_id', workerId)
      .select('job_id')
      .maybeSingle();
    if (error) throw error;
    if (!data) throw new Error('Job assignment was not found or you do not have permission to update it.');
    return { jobId, status };
  },

  async earnings() {
    const client = getSupabaseClient();
    const workerId = await getWorkerId(client);
    return earningsSummary(await getAssignments(client, workerId));
  },

  async profile() {
    const client = getSupabaseClient();
    const workerId = await getWorkerId(client);
    const { data, error } = await client
      .from('profiles')
      .select('id,full_name,email,phone,worker:worker_profiles(*)')
      .eq('id', workerId)
      .single();
    if (error) throw error;
    if (!data.worker) throw new Error('Your worker profile is missing. Apply the Supabase profile trigger migration.');

    return {
      id: data.id,
      name: data.full_name,
      email: data.email,
      phone: data.phone,
      rating: Number(data.worker.rating),
      jobs: data.worker.completed_jobs,
      status: data.worker.verification_status,
      skills: data.worker.skills,
      is_crew_leader: data.worker.is_crew_leader
    };
  }
};
