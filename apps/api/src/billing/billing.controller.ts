import { Body, Controller, Get, Param, Post, Query, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { PermissionsGuard } from '../common/authorization/permissions.guard';
import { RequirePermission } from '../common/authorization/permissions.decorator';
import { BillingService } from './billing.service';
import { StartTrialDto } from './dto/start-trial.dto';
import { ChangePlanDto } from './dto/change-plan.dto';
import { CreateCreditTopUpDto } from './dto/create-credit-topup.dto';
import { ConfirmCreditTopUpDto } from './dto/confirm-credit-topup.dto';

@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('orgs/:orgId/billing')
export class BillingController {
  constructor(private readonly billingService: BillingService) {}

  @RequirePermission('org:billing:read')
  @Get()
  getSubscription(@Param('orgId') orgId: string) {
    return this.billingService.getSubscription(orgId);
  }

  @RequirePermission('org:billing:manage')
  @Post('trial')
  startTrial(@Param('orgId') orgId: string, @Body() dto: StartTrialDto) {
    return this.billingService.startTrial(orgId, dto);
  }

  @RequirePermission('org:billing:manage')
  @Post('plan')
  changePlan(@Param('orgId') orgId: string, @Body() dto: ChangePlanDto) {
    return this.billingService.changePlan(orgId, dto);
  }

  @RequirePermission('org:billing:manage')
  @Post('credits')
  createCreditTopUp(@Param('orgId') orgId: string, @Body() dto: CreateCreditTopUpDto) {
    return this.billingService.createCreditTopUp(orgId, dto.amountPaise);
  }

  // Called by the frontend right after Checkout completes — verifies the
  // signature and credits the wallet synchronously, so the org sees their
  // balance update immediately rather than depending on the webhook
  // reaching a real public endpoint (see BillingService.confirmCreditTopUp).
  @RequirePermission('org:billing:manage')
  @Post('credits/confirm')
  confirmCreditTopUp(@Body() dto: ConfirmCreditTopUpDto) {
    return this.billingService.confirmCreditTopUp(dto.razorpay_order_id, dto.razorpay_payment_id, dto.razorpay_signature);
  }

  // Separate from the composite GET above since it takes a date range —
  // forcing a usage-history query into every billing-tab page load would
  // be wasted work on every visit that doesn't render the chart yet.
  @RequirePermission('org:billing:read')
  @Get('usage')
  getUsage(@Param('orgId') orgId: string, @Query('from') from: string, @Query('to') to: string) {
    return this.billingService.getUsageSummary(orgId, new Date(from), new Date(to));
  }
}

// Global catalog, not org-scoped — every org sees the same plans, so this
// doesn't need @RequirePermission or an :orgId param, just authentication.
@UseGuards(JwtAuthGuard)
@Controller('plans')
export class PlansController {
  constructor(private readonly billingService: BillingService) {}

  @Get()
  list() {
    return this.billingService.listPlans();
  }
}
