// The live hospital-data tools and their MCP endpoint against a real database.
import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import { PrismaPg } from '@prisma/adapter-pg';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { AppModule } from '../src/app.module.js';
import { PrismaClient } from '../src/generated/prisma/client.js';
import { HospitalToolsService } from '../src/modules/hospital-tools/hospital-tools.service.js';
import { addDays, cairoInstant, cairoToday } from '../src/shared/cairo-time.js';

const enabled = Boolean(
  process.env.DATABASE_URL && process.env.SEED_DATABASE_URL,
);
const as = (id: string, role: string) => ({
  'X-User-Id': id,
  'X-User-Type': role === 'PATIENT' ? 'PATIENT' : 'STAFF',
  'X-User-Roles': role === 'PATIENT' ? '' : role,
});

describe.skipIf(!enabled)(
  'Live hospital-data tools and MCP (e2e, real database)',
  { timeout: 15_000 },
  () => {
    let app: INestApplication<App>;
    let seed: PrismaClient;
    let tools: HospitalToolsService;
    const http = () => request(app.getHttpServer());
    // Mid-morning Cairo time, tomorrow, so the fixture's slots are all ahead of "now".
    const day = addDays(cairoToday(), 1);
    const NOW = cairoInstant(day, 10 * 60 + 30);

    beforeAll(async () => {
      seed = new PrismaClient({
        adapter: new PrismaPg({
          connectionString: process.env.SEED_DATABASE_URL,
        }),
      });
      const module = await Test.createTestingModule({
        imports: [AppModule],
      }).compile();
      app = module.createNestApplication();
      await app.listen(0);
      tools = app.get(HospitalToolsService);
    });
    afterAll(async () => {
      await app?.close();
      await seed?.$disconnect();
    });

    const fixture = async () => {
      const tag = randomUUID().slice(0, 8);
      const department = await seed.department.create({
        data: {
          kind: 'CLINICAL',
          nameEn: `Bonesynth ${tag}`,
          nameAr: `عظام تجريبي ${tag}`,
        },
      });
      const clinic = await seed.clinic.create({
        data: {
          departmentId: department.id,
          nameEn: `Bonesynth Clinic ${tag}`,
          nameAr: 'عيادة تجريبية',
          building: 'B',
          floor: '2',
          directionsEn: 'Second floor, left of the lifts',
          directionsAr: 'الدور الثاني',
        },
      });
      const doctor = await seed.account.create({
        data: {
          type: 'STAFF',
          name: `Dr. Synth ${tag}`,
          email: `${randomUUID()}@synthetic.test`,
          roles: ['DOCTOR'],
          passwordHash: 'fake',
        },
      });
      const admin = await seed.account.create({
        data: {
          type: 'STAFF',
          name: 'Synthetic Admin',
          email: `${randomUUID()}@synthetic.test`,
          roles: ['ADMIN'],
          passwordHash: 'fake',
        },
      });
      const patient = await seed.account.create({
        data: {
          type: 'PATIENT',
          name: `Secret Patient ${tag}`,
          phone: `+2019${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`,
          phoneVerifiedAt: new Date(),
          passwordHash: 'fake',
        },
      });
      await seed.staffClinic.create({
        data: { staffId: doctor.id, clinicId: clinic.id },
      });
      const slot = (minutes: number) =>
        seed.slot.create({
          data: {
            doctorId: doctor.id,
            clinicId: clinic.id,
            startsAt: cairoInstant(day, minutes),
            endsAt: cairoInstant(day, minutes + 15),
          },
        });
      // 09:00 (booked, the patient is waiting), 10:00, 11:00 and 12:45 free.
      const booked = await slot(9 * 60);
      await seed.appointment.create({
        data: {
          patientId: patient.id,
          slotId: booked.id,
          status: 'CHECKED_IN',
          checkedInAt: NOW,
          rescheduleReason: `Moved for ${patient.name}, ${patient.phone}`,
        },
      });
      await slot(10 * 60);
      await slot(11 * 60);
      await slot(12 * 60 + 45);
      await seed.doctorAbsence.create({
        data: {
          doctorId: doctor.id,
          fromDay: new Date(`${addDays(day, 3)}T00:00:00Z`),
          toDay: new Date(`${addDays(day, 4)}T00:00:00Z`),
          reason: 'Personal reason',
          recordedById: admin.id,
        },
      });
      return { tag, department, clinic, doctor, admin, patient };
    };
    type Fixture = Awaited<ReturnType<typeof fixture>>;
    const run = (f: Fixture, name: string, args: Record<string, unknown>) =>
      tools.run(name, args, { audience: 'PATIENT', language: 'en', now: NOW });
    const runSelf = (f: Fixture, name: string) =>
      tools.run(
        name,
        {},
        {
          audience: 'PATIENT',
          language: 'en',
          now: NOW,
          caller: { id: f.patient.id, type: 'PATIENT', roles: [] },
        },
      );
    const noPatientData = (f: Fixture, result: unknown) => {
      const text = JSON.stringify(result);
      expect(text).not.toContain(f.patient.name);
      expect(text).not.toContain(f.patient.phone!);
      expect(text).not.toContain('Personal reason');
    };

    it('says who is on duty, where, until when and how many free times they have left', async () => {
      const f = await fixture();
      const result = await run(f, 'doctors_on_duty', {
        department: `bonesynth ${f.tag}`,
        date: day,
      });
      expect(result).toMatchObject({
        date: day,
        doctors: [
          {
            doctor: f.doctor.name,
            clinic: `Bonesynth Clinic ${f.tag}`,
            building: 'B',
            floor: '2',
            from: '09:00',
            to: '13:00',
            workingNow: true,
            freeTimesLeft: 2,
          },
        ],
      });
      noPatientData(f, result);
    });

    it('lists doctors and gives admins aggregate patient counts without patient details', async () => {
      const f = await fixture();
      const directory = await run(f, 'doctor_directory', {
        department: f.department.nameEn,
      });
      expect(directory).toMatchObject({
        doctors: [
          { doctor: f.doctor.name, clinics: [{ clinic: f.clinic.nameEn }] },
        ],
      });

      const counts = await tools.run(
        'patient_counts',
        {},
        {
          audience: 'ADMIN',
          language: 'en',
          now: NOW,
        },
      );
      expect(counts).toMatchObject({
        patientProfiles: expect.any(Number),
        activePatients: expect.any(Number),
        inactivePatients: expect.any(Number),
      });
      noPatientData(f, counts);
    });

    it('binds patient-self tools to the signed-in patient and never accepts a model patient ID', async () => {
      const f = await fixture();
      expect(await run(f, 'my_appointments', {})).toEqual({
        error: 'This tool requires the signed-in patient.',
      });
      expect(
        await tools.run(
          'my_appointments',
          {},
          { audience: 'ADMIN', language: 'en', now: NOW },
        ),
      ).toEqual({ error: 'Unknown tool: my_appointments' });

      const appointments = await runSelf(f, 'my_appointments');
      expect(appointments).toMatchObject({
        upcoming: [
          {
            status: 'CHECKED_IN',
            doctor: f.doctor.name,
            clinic: f.clinic.nameEn,
            rescheduleReason: 'Moved for [patient], [redacted]',
          },
        ],
      });
      const current = await runSelf(f, 'my_current_visit');
      expect(current).toMatchObject({
        currentVisit: {
          status: 'CHECKED_IN',
          doctor: f.doctor.name,
          clinic: f.clinic.nameEn,
          peopleAhead: 0,
        },
      });
      for (const result of [appointments, current]) {
        const text = JSON.stringify(result);
        expect(text).not.toContain(f.patient.id);
        expect(text).not.toContain(f.patient.name);
        expect(text).not.toContain(f.patient.phone!);
      }
    });

    it("gives a doctor's schedule, the next free times, who is away (without the reason) and the queue", async () => {
      const f = await fixture();
      const schedule = await run(f, 'doctor_schedule', {
        doctor: `Dr. Synth ${f.tag}`,
        days: 7,
      });
      expect(schedule).toMatchObject({
        doctors: [
          {
            doctor: f.doctor.name,
            working: [{ date: day, from: '09:00', to: '13:00' }],
            away: [{ from: addDays(day, 3), to: addDays(day, 4) }],
          },
        ],
      });
      const free = await run(f, 'next_free_times', { doctor: f.tag, limit: 5 });
      expect((free.freeTimes as { time: string }[]).map((t) => t.time)).toEqual(
        ['11:00', '12:45'],
      );
      const away = await run(f, 'doctors_away', {
        department: f.department.nameEn,
      });
      expect(away.away).toEqual([
        { doctor: f.doctor.name, from: addDays(day, 3), to: addDays(day, 4) },
      ]);
      const queue = await run(f, 'queue_status', {
        department: f.department.nameEn,
      });
      expect(queue.queues).toEqual([
        expect.objectContaining({
          doctor: f.doctor.name,
          waiting: 1,
          withDoctor: 0,
        }),
      ]);
      for (const result of [schedule, free, away, queue])
        noPatientData(f, result);
    });

    it('answers bad input with an error the model can act on', async () => {
      const f = await fixture();
      expect(await run(f, 'doctor_schedule', {})).toEqual({
        error: 'doctor is required.',
      });
      expect(
        (await run(f, 'doctors_on_duty', { department: 'no such place xyz' }))
          .error,
      ).toContain('No department');
      expect((await run(f, 'next_free_times', { limit: 99 })).error).toContain(
        'limit',
      );
      expect(await run(f, 'drop_tables', {})).toEqual({
        error: 'Unknown tool: drop_tables',
      });
    });

    it('serves the same tools over MCP, to admins only', async () => {
      const f = await fixture();
      const rpc = (body: object, role = 'ADMIN', id = f.admin.id) =>
        http().post('/mcp').set(as(id, role)).send(body);

      const init = await rpc({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-06-18',
          capabilities: {},
          clientInfo: { name: 't', version: '1' },
        },
      }).expect(200);
      expect(init.body.result).toMatchObject({
        protocolVersion: '2025-06-18',
        serverInfo: { name: 'wasla-hospital-data' },
        capabilities: { tools: {} },
      });
      await rpc({ jsonrpc: '2.0', method: 'notifications/initialized' }).expect(
        202,
      );

      const list = await rpc({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/list',
      }).expect(200);
      expect(
        list.body.result.tools.map((t: { name: string }) => t.name).sort(),
      ).toEqual([
        'clinic_locations',
        'doctor_directory',
        'doctor_schedule',
        'doctors_away',
        'doctors_on_duty',
        'next_free_times',
        'patient_counts',
        'queue_status',
      ]);
      expect(list.body.result.tools[0].inputSchema).toMatchObject({
        type: 'object',
        properties: { department: { type: 'string' } },
      });

      const call = await rpc({
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: {
          name: 'clinic_locations',
          arguments: { department: f.department.nameEn },
        },
      }).expect(200);
      expect(call.body.result.isError).toBe(false);
      expect(call.body.result.structuredContent.clinics[0]).toMatchObject({
        building: 'B',
        floor: '2',
        directions: 'Second floor, left of the lifts',
      });
      expect(JSON.parse(call.body.result.content[0].text)).toEqual(
        call.body.result.structuredContent,
      );

      const unknown = await rpc({
        jsonrpc: '2.0',
        id: 4,
        method: 'resources/list',
      }).expect(200);
      expect(unknown.body.error.code).toBe(-32601);
      await http().get('/mcp').set(as(f.admin.id, 'ADMIN')).expect(405);
      await rpc(
        { jsonrpc: '2.0', id: 5, method: 'tools/list' },
        'PATIENT',
        f.patient.id,
      ).expect(403);
      await rpc(
        { jsonrpc: '2.0', id: 6, method: 'tools/list' },
        'DOCTOR',
        f.doctor.id,
      ).expect(403);
    });
  },
);
