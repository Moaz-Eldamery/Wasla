import { Body, Controller, Get, HttpCode, Param, Post } from '@nestjs/common';
import { IdPipe } from '../../shared/api-error.js';
import { CurrentCaller, type Caller } from '../../shared/caller.js';
import { Roles } from '../../shared/roles.guard.js';
import { CancelSeriesDto, SeriesDto } from './dto/series.dto.js';
import { SeriesService } from './series.service.js';

/** Repeating follow-up visits (KAN-60), booked and cancelled by receptionists. */
@Controller()
export class SeriesController {
  constructor(private readonly series: SeriesService) {}

  @Post('appointments/:appointmentId/series')
  @Roles('RECEPTIONIST')
  book(@CurrentCaller() caller: Caller, @Param('appointmentId', IdPipe) appointmentId: string, @Body() body: SeriesDto) {
    return this.series.book(caller, appointmentId, body);
  }

  @Get('appointments/:appointmentId/series')
  @Roles('RECEPTIONIST')
  fromVisit(@CurrentCaller() caller: Caller, @Param('appointmentId', IdPipe) appointmentId: string) {
    return this.series.fromVisit(caller, appointmentId);
  }

  @Post('series/:seriesId/cancel')
  @Roles('RECEPTIONIST')
  @HttpCode(200)
  cancel(@CurrentCaller() caller: Caller, @Param('seriesId', IdPipe) seriesId: string, @Body() body: CancelSeriesDto) {
    return this.series.cancel(caller, seriesId, body);
  }
}
