import { getSupabaseClient } from '../lib/supabase.js';
import { formatApiError, logDevError } from '../utils/errors.js';
import { extractCoordinates } from '../utils/location.js';

async function getWorkerId(client) {
  const { data, error } = await client.auth.getUser();
  if (error) {
    logDevError('workers.auth', error);
    throw new Error(formatApiError(error, 'Sign in to access your worker account.'));
  }
  if (!data.user) throw new Error('Sign in to access your worker account.');
  return data.user.id;
}

async function getAssignments(client, workerId) {
  const { data, error } = await client
    .from('job_assignments')
    .select('id,worker_pay,status,assigned_at,completed_at,job:jobs(job_code,category_name,scheduled_date)')
    .eq('worker_id', workerId)
    .order('assigned_at', { ascending: false });
  if (error) {
    logDevError('workers.assignments', error);
    throw new Error(formatApiError(error, 'Could not load worker assignments.'));
  }
  return data || [];
}

function decodeEwkbPoint(hex) {
  if (typeof hex !== 'string' || !/^[0-9a-f]+$/i.test(hex) || hex.length < 42) return null;
  try {
    const bytes = new Uint8Array(hex.length / 2);
    for (let i = 0; i < bytes.length; i += 1) {
      bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
    }
    const view = new DataView(bytes.buffer);
    const littleEndian = view.getUint8(0) === 1;
    const type = view.getUint32(1, littleEndian);
    const hasSrid = (type & 0x20000000) !== 0;
    const geomType = type & 0xff;
    if (geomType !== 1) return null;
    const offset = hasSrid ? 9 : 5;
    if (bytes.length < offset + 16) return null;
    const lng = view.getFloat64(offset, littleEndian);
    const lat = view.getFloat64(offset + 8, littleEndian);
    return extractCoordinates({ lat, lng });
  } catch {
    return null;
  }
}

function mapLocation(value) {
  if (value?.type === 'Point' && Array.isArray(value.coordinates)) {
    return extractCoordinates({ lat: value.coordinates[1], lng: value.coordinates[0] });
  }
  if (typeof value === 'string') {
    const ewkb = decodeEwkbPoint(value.trim());
    if (ewkb) return ewkb;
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

function mapAvailableJob(job) {
  return {
    id: job.id,
    jobCode: job.job_code,
    category: job.category_name,
    title: job.title,
    description: job.description,
    locationArea: job.location_area,
    workersNeeded: job.workers_needed,
    workersAllocated: job.workers_allocated,
    openPositions: job.open_positions,
    durationHours: job.duration_hours,
    scheduledAt: `${job.scheduled_date}T${job.scheduled_time}`,
    estimatedPay: Number(job.estimated_pay),
    status: job.status
  };
}

function mapInvitation(invitation) {
  return {
    id: invitation.id,
    jobId: invitation.job?.job_code || invitation.job_id,
    type: invitation.job?.category_name || 'Manual Task',
    distance: invitation.distance_km,
    duration: invitation.job?.duration_hours,
    pay: Number(invitation.offered_pay),
    address: invitation.job?.location_address || 'Address provided on acceptance',
    expiresAt: new Date(invitation.expires_at).getTime()
  };
}

export function createWorkersApi(getClient = getSupabaseClient) {
  return {
  async availableJobs() {
    const client = getClient();
    await getWorkerId(client);
    const { data, error } = await client.rpc('get_available_jobs', { p_job_id: null });
    if (error) {
      logDevError('workers.availableJobs', error);
      throw new Error(formatApiError(error, 'Could not load available jobs.'));
    }
    return (data || []).map(mapAvailableJob);
  },

  async availableJob(jobId) {
    const client = getClient();
    await getWorkerId(client);
    const { data, error } = await client.rpc('get_available_jobs', { p_job_id: jobId });
    if (error) {
      logDevError('workers.availableJob', error);
      throw new Error(formatApiError(error, 'Could not load job details.'));
    }
    return data?.[0] ? mapAvailableJob(data[0]) : null;
  },

  async dashboard() {
    const client = getClient();
    const workerId = await getWorkerId(client);
    const [profileResult, invitationsResult, assignments] = await Promise.all([
      client.from('worker_profiles').select('*').eq('user_id', workerId).single(),
      client.from('job_invitations')
        .select('*, job:jobs(*)')
        .eq('worker_id', workerId)
        .eq('status', 'pending')
        .gt('expires_at', new Date().toISOString())
        .order('created_at', { ascending: false }),
      getAssignments(client, workerId)
    ]);
    if (profileResult.error) {
      logDevError('workers.dashboard.profile', profileResult.error);
      throw new Error(formatApiError(profileResult.error, 'Could not load worker profile.'));
    }
    if (invitationsResult.error) {
      logDevError('workers.dashboard.invitations', invitationsResult.error);
      throw new Error(formatApiError(invitationsResult.error, 'Could not load nearby job invitations.'));
    }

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
      requests: (invitationsResult.data || []).map(mapInvitation)
    };
  },

  async setAvailability(online, location) {
    const client = getClient();
    const workerId = await getWorkerId(client);
    const updatePayload = {
      availability_status: online ? 'available' : 'offline',
      location_sharing_enabled: online,
      updated_at: new Date().toISOString()
    };
    if (!online) {
      updatePayload.location = null;
      updatePayload.last_location_update = null;
    } else if (location) {
      const coords = extractCoordinates(location);
      if (coords) {
        updatePayload.location = `SRID=4326;POINT(${coords.lng} ${coords.lat})`;
        updatePayload.last_location_update = new Date().toISOString();
      }
    }

    const { data, error } = await client.from('worker_profiles').update(updatePayload).eq('user_id', workerId).select('user_id').maybeSingle();
    if (error) {
      logDevError('workers.setAvailability', error);
      throw new Error(formatApiError(error, 'Could not update availability.'));
    }
    if (!data) throw new Error('Worker profile was not found or could not be updated.');
    return { online, location_sharing_enabled: online, location: online ? location : null };
  },

  async setLocationSharing(enabled, location) {
    const client = getClient();
    const workerId = await getWorkerId(client);
    const updatePayload = {
      location_sharing_enabled: enabled,
      availability_status: enabled ? 'available' : 'offline',
      updated_at: new Date().toISOString()
    };
    if (!enabled) {
      updatePayload.location = null;
      updatePayload.last_location_update = null;
    } else if (location) {
      const coords = extractCoordinates(location);
      if (coords) {
        updatePayload.location = `SRID=4326;POINT(${coords.lng} ${coords.lat})`;
        updatePayload.last_location_update = new Date().toISOString();
      }
    }

    const { data, error } = await client.from('worker_profiles').update(updatePayload).eq('user_id', workerId).select('user_id').maybeSingle();
    if (error) {
      logDevError('workers.setLocationSharing', error);
      throw new Error(formatApiError(error, 'Could not update location sharing.'));
    }
    if (!data) throw new Error('Worker profile was not found or could not be updated.');
    return { enabled, location: enabled ? location : null };
  },

  async updateLocation(location) {
    const coords = extractCoordinates(location);
    if (!coords) return { updated: false };

    const client = getClient();
    const workerId = await getWorkerId(client);
    const now = new Date().toISOString();
    const { data, error } = await client
      .from('worker_profiles')
      .update({
        location: `SRID=4326;POINT(${coords.lng} ${coords.lat})`,
        last_location_update: now,
        updated_at: now
      })
      .eq('user_id', workerId)
      .eq('location_sharing_enabled', true)
      .select('user_id')
      .maybeSingle();
    if (error) {
      logDevError('workers.updateLocation', error);
      throw new Error(formatApiError(error, 'Could not update your live location.'));
    }
    return { updated: Boolean(data), last_location_update: data ? now : null };
  },

  async nearby(location, radiusKm = 15, skills = [], scheduledDate) {
    const targetCoords = extractCoordinates(location);
    if (!targetCoords) return [];

    const { data, error } = await getClient().rpc('find_eligible_workers', {
      p_lat: targetCoords.lat,
      p_lng: targetCoords.lng,
      p_radius_km: radiusKm,
      p_category_name: skills[0] || null,
      p_scheduled_date: scheduledDate ? String(scheduledDate).slice(0, 10) : new Date().toISOString().split('T')[0],
      p_limit: 25
    });
    if (error) {
      logDevError('workers.nearby', error);
      throw new Error(formatApiError(error, 'Could not load nearby available workers.'));
    }

    return (data || []).map((worker) => ({
      id: worker.worker_id,
      name: worker.full_name,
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
    const client = getClient();
    const workerId = await getWorkerId(client);
    const { data: workerProfile, error: profileError } = await client
      .from('worker_profiles')
      .select('user_id')
      .eq('user_id', workerId)
      .maybeSingle();
    if (profileError) {
      logDevError('workers.requests.profile', profileError);
      throw new Error(formatApiError(profileError, 'Could not load your worker profile.'));
    }
    if (!workerProfile) throw new Error('Your worker profile is missing. Apply the Supabase profile trigger migration.');

    const { data, error } = await client
      .from('job_invitations')
      .select('id,job_id,offered_pay,distance_km,expires_at,job:jobs(job_code,category_name,duration_hours,location_address)')
      .eq('worker_id', workerId)
      .eq('status', 'pending')
      .gt('expires_at', new Date().toISOString())
      .order('created_at', { ascending: false });
    if (error) {
      logDevError('workers.requests.invitations', error);
      throw new Error(formatApiError(error, 'Could not load incoming requests.'));
    }

    return (data || []).map(mapInvitation);
  },

  async activeJob() {
    const client = getClient();
    const workerId = await getWorkerId(client);
    const [{ data: assignment, error }, { data: workerProfile }] = await Promise.all([
      client
        .from('job_assignments')
        .select('*, job:jobs(*)')
        .eq('worker_id', workerId)
        .in('status', ['assigned', 'checked_in', 'in_progress'])
        .order('assigned_at', { ascending: false })
        .limit(1)
        .maybeSingle(),
      client
        .from('worker_profiles')
        .select('location')
        .eq('user_id', workerId)
        .maybeSingle()
    ]);
    if (error) {
      logDevError('workers.activeJob', error);
      throw new Error(formatApiError(error, 'Could not load your active job.'));
    }
    if (!assignment?.job) return null;

    const job = assignment.job;
    return {
      id: job.id,
      jobCode: job.job_code,
      type: job.category_name,
      title: job.title,
      description: job.description,
      duration: job.duration_hours,
      date: `${job.scheduled_date}T${job.scheduled_time}`,
      location: {
        lat: Number(job.location_lat),
        lng: Number(job.location_lng),
        address: job.location_address
      },
      workerLocation: mapLocation(workerProfile?.location),
      status: assignmentStatusToUi(assignment.status),
      pay: Number(assignment.worker_pay),
      workerStatus: assignment.status
    };
  },

  async respond(requestId, decision) {
    const client = getClient();
    if (!['accept', 'decline'].includes(decision)) throw new Error('Choose whether to accept or decline this invitation.');
    const { data, error } = await client.rpc('respond_to_job_invitation', {
      p_invitation_id: requestId,
      p_decision: decision
    });
    if (error) {
      logDevError('workers.respond', error);
      throw new Error(formatApiError(error, 'Could not respond to this invitation.'));
    }
    return data;
  },

  async updateJob(jobId, status) {
    const client = getClient();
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
    if (error) {
      logDevError('workers.updateJob', error);
      throw new Error(formatApiError(error, 'Could not update job progress.'));
    }
    if (!data) throw new Error('Job assignment was not found or you do not have permission to update it.');
    return { jobId, status };
  },

  async earnings() {
    const client = getClient();
    const workerId = await getWorkerId(client);
    return earningsSummary(await getAssignments(client, workerId));
  },

  async profile() {
    const client = getClient();
    const workerId = await getWorkerId(client);
    const { data, error } = await client
      .from('profiles')
      .select('id,full_name,email,phone,worker:worker_profiles!worker_profiles_user_id_fkey(*)')
      .eq('id', workerId)
      .single();
    if (error) {
      logDevError('workers.profile', error);
      throw new Error(formatApiError(error, 'Could not load your worker profile.'));
    }
    const worker = Array.isArray(data?.worker) ? data.worker[0] : data?.worker;
    if (!worker) throw new Error('Your worker profile is missing. Apply the Supabase profile trigger migration.');

    return {
      id: data.id,
      name: data.full_name,
      email: data.email,
      phone: data.phone,
      rating: Number(worker.rating),
      jobs: worker.completed_jobs,
      status: worker.verification_status,
      skills: worker.skills,
      is_crew_leader: worker.is_crew_leader
    };
  }
  };
}

export const workersApi = createWorkersApi();
