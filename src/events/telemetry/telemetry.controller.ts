import { Body, Controller, Delete, Get, Headers, HttpCode, Param, ParseUUIDPipe, Post, Put, Res, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import { TeamManage } from '../../auth/team-manage.guard.js';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard.js';
import { User } from '../../users/user.entity.js';
import { UpdateTelemetryLinkDto } from './dto/update-telemetry-link.dto.js';
import { TelemetryIngestService } from './telemetry-ingest.service.js';
import { TelemetryStateService } from './telemetry-state.service.js';
import { type TelemetryLink, TelemetryLinkService } from './telemetry-link.service.js';
import { type TelemetryHistory, type TelemetryView, TelemetryReadService } from './telemetry-read.service.js';

/** Where the W2W Overlays desktop app sends a team car's live laps and status. No login: the app
 * authenticates with the team's telemetry token (Authorization: Bearer <token>). The body is validated by
 * the service itself (typed `unknown` so the global pipe leaves it alone): unknown extra fields from a newer
 * app are fine, and a single bad lap is skipped instead of failing the whole request. */
@Controller('telemetry')
export class TelemetryIngestController {
  constructor(private readonly ingestService: TelemetryIngestService) {}

  @Post('ingest')
  @HttpCode(204)
  async ingest(@Headers('authorization') authorization: string | undefined, @Body() body: unknown): Promise<void> {
    await this.ingestService.ingest(authorization, body);
  }
}

/** The latest status of the team car for a teammate's overlay app, by the same token as the ingest (no login,
 * no cookies, no CORS: the app is not a browser). 204 without a body when there is nothing to offer. */
@Controller('telemetry')
export class TelemetryStateController {
  constructor(private readonly stateService: TelemetryStateService) {}

  @Get('state')
  async get(
    @Headers('authorization') authorization: string | undefined,
    @Headers('if-none-match') ifNoneMatch: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ): Promise<{ receivedAt: string; ageSeconds: number; state: Record<string, unknown> } | undefined> {
    const result = await this.stateService.read(authorization);
    res.setHeader('Cache-Control', 'no-cache');
    if (!result) {
      res.status(204);
      return undefined;
    }
    const etag = `"${result.receivedAt.getTime()}"`;
    res.setHeader('ETag', etag);
    const known = (ifNoneMatch ?? '').split(',').map((tag) => tag.trim().replace(/^W\//, ''));
    if (known.includes(etag)) {
      res.status(304);
      return undefined;
    }
    return { receivedAt: result.receivedAt.toISOString(), ageSeconds: result.ageSeconds, state: result.state };
  }
}

/** The team's telemetry token, for pasting into the desktop app: admins and the team's leads only (it is a
 * credential). */
@Controller('events/:eventId/teams/:teamId/telemetry-link')
@UseGuards(JwtAuthGuard)
export class TelemetryLinkController {
  constructor(private readonly links: TelemetryLinkService) {}

  @Get()
  @TeamManage()
  get(@Param('eventId', ParseUUIDPipe) eventId: string, @Param('teamId', ParseUUIDPipe) teamId: string): Promise<TelemetryLink> {
    return this.links.get(eventId, teamId);
  }

  @Put()
  @TeamManage()
  update(
    @Param('eventId', ParseUUIDPipe) eventId: string,
    @Param('teamId', ParseUUIDPipe) teamId: string,
    @Body() dto: UpdateTelemetryLinkDto,
  ): Promise<TelemetryLink> {
    return this.links.update(eventId, teamId, dto);
  }
}

/** The live data of a team car for the planner: anyone who may see the team's plan. Never part of the
 * public follow page or the overlay. */
@Controller('events/:eventId/teams/:teamId/telemetry')
@UseGuards(JwtAuthGuard)
export class TelemetryController {
  constructor(private readonly reader: TelemetryReadService) {}

  @Get()
  get(
    @Param('eventId', ParseUUIDPipe) eventId: string,
    @Param('teamId', ParseUUIDPipe) teamId: string,
    @CurrentUser() user: User,
  ): Promise<TelemetryView> {
    return this.reader.get(eventId, teamId, user);
  }

  /** The planner's question after a driver change or a refuelling stop was answered with "no new stint". */
  @Delete('stint-change')
  @HttpCode(204)
  @TeamManage()
  dismissStintChange(@Param('eventId', ParseUUIDPipe) eventId: string, @Param('teamId', ParseUUIDPipe) teamId: string): Promise<void> {
    return this.reader.dismissStintChange(eventId, teamId);
  }

  /** Pace from earlier races with the same car and track (stored live laps), for planning this one. */
  @Get('history')
  history(
    @Param('eventId', ParseUUIDPipe) eventId: string,
    @Param('teamId', ParseUUIDPipe) teamId: string,
    @CurrentUser() user: User,
  ): Promise<TelemetryHistory> {
    return this.reader.history(eventId, teamId, user);
  }
}
