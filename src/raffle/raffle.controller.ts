import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import { Roles } from '../common/decorators/roles.decorator.js';
import { Role } from '../common/enums/role.enum.js';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard.js';
import { RolesGuard } from '../common/guards/roles.guard.js';
import { User } from '../users/user.entity.js';
import { CreateRaffleAdjustmentDto } from './dto/create-raffle-adjustment.dto.js';
import { CreateRaffleCycleDto } from './dto/create-raffle-cycle.dto.js';
import { RunRaffleDrawDto } from './dto/run-raffle-draw.dto.js';
import { SetRaffleWinnerClaimedDto } from './dto/set-raffle-winner-claimed.dto.js';
import { UpdateRaffleCycleDto } from './dto/update-raffle-cycle.dto.js';
import { UpdateRaffleDrawDto } from './dto/update-raffle-draw.dto.js';
import { RaffleService } from './raffle.service.js';

/** The season raffle. Members see their own entries, the standings and the draws; admins manage
 * cycles, run the draws and hand out the prizes. */
@Controller('raffle')
@UseGuards(JwtAuthGuard)
export class RaffleController {
  constructor(private readonly raffleService: RaffleService) {}

  /** The running cycle (or `cycleId`): the viewer's entries, the draws and the standings. */
  @Get('overview')
  overview(@CurrentUser() user: User, @Query('cycleId', new ParseUUIDPipe({ optional: true })) cycleId?: string) {
    return this.raffleService.overview(user, cycleId);
  }

  @Get('cycles/:id/entries')
  @UseGuards(RolesGuard)
  @Roles(Role.ADMIN)
  entries(@Param('id', ParseUUIDPipe) id: string) {
    return this.raffleService.entriesTable(id);
  }

  @Post('cycles')
  @UseGuards(RolesGuard)
  @Roles(Role.ADMIN)
  createCycle(@Body() dto: CreateRaffleCycleDto) {
    return this.raffleService.createCycle(dto);
  }

  @Patch('cycles/:id')
  @UseGuards(RolesGuard)
  @Roles(Role.ADMIN)
  updateCycle(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateRaffleCycleDto) {
    return this.raffleService.updateCycle(id, dto);
  }

  @Delete('cycles/:id')
  @UseGuards(RolesGuard)
  @Roles(Role.ADMIN)
  deleteCycle(@Param('id', ParseUUIDPipe) id: string) {
    return this.raffleService.deleteCycle(id);
  }

  @Post('cycles/:id/adjustments')
  @UseGuards(RolesGuard)
  @Roles(Role.ADMIN)
  addAdjustment(@Param('id', ParseUUIDPipe) id: string, @Body() dto: CreateRaffleAdjustmentDto, @CurrentUser() user: User) {
    return this.raffleService.addAdjustment(id, dto, user);
  }

  @Delete('adjustments/:id')
  @UseGuards(RolesGuard)
  @Roles(Role.ADMIN)
  removeAdjustment(@Param('id', ParseUUIDPipe) id: string) {
    return this.raffleService.removeAdjustment(id);
  }

  @Patch('draws/:id')
  @UseGuards(RolesGuard)
  @Roles(Role.ADMIN)
  updateDraw(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateRaffleDrawDto) {
    return this.raffleService.updateDraw(id, dto);
  }

  @Get('draws/:id/pool')
  @UseGuards(RolesGuard)
  @Roles(Role.ADMIN)
  drawPool(@Param('id', ParseUUIDPipe) id: string) {
    return this.raffleService.drawPool(id);
  }

  @Post('draws/:id/run')
  @HttpCode(200)
  @UseGuards(RolesGuard)
  @Roles(Role.ADMIN)
  runDraw(@Param('id', ParseUUIDPipe) id: string, @Body() dto: RunRaffleDrawDto, @CurrentUser() user: User) {
    return this.raffleService.runDraw(id, user, dto.early === true);
  }

  @Patch('winners/:id')
  @UseGuards(RolesGuard)
  @Roles(Role.ADMIN)
  setClaimed(@Param('id', ParseUUIDPipe) id: string, @Body() dto: SetRaffleWinnerClaimedDto) {
    return this.raffleService.setWinnerClaimed(id, dto.claimed);
  }

  @Post('winners/:id/redraw')
  @HttpCode(200)
  @UseGuards(RolesGuard)
  @Roles(Role.ADMIN)
  redraw(@Param('id', ParseUUIDPipe) id: string) {
    return this.raffleService.redrawWinner(id);
  }
}
