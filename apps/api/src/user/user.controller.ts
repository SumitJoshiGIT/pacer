import {
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { JwtAuthGuard, requireUserId } from '../auth/guards/jwt-auth.guard';
import type { AuthenticatedRequest } from '../auth/guards/jwt-auth.guard';
import { FindUsersQueryDto } from './dto/find-users-query.dto';
import { UpdateUserDto } from './dto/update-user.dto';
import { UserService } from './user.service';

@UseGuards(JwtAuthGuard)
@Controller('users')
export class UserController {
  constructor(private readonly userService: UserService) {}

  @Get('me')
  getMe(@Req() req: AuthenticatedRequest) {
    return this.userService.findMe(requireUserId(req));
  }

  @Patch('me')
  updateMe(@Req() req: AuthenticatedRequest, @Body() dto: UpdateUserDto) {
    return this.userService.updateMe(requireUserId(req), dto);
  }

  @Get()
  findAll(@Query() query: FindUsersQueryDto, @Req() req: AuthenticatedRequest) {
    return this.userService.findAll(query, requireUserId(req));
  }

  @Get(':userId')
  findOne(@Param('userId') userId: string, @Req() req: AuthenticatedRequest) {
    return this.userService.findVisible(userId, requireUserId(req));
  }
}
