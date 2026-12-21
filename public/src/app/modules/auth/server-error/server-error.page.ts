import { Component, OnDestroy, OnInit } from '@angular/core';
import { CommonModule } from '@angular/common';
import { Router, ActivatedRoute } from '@angular/router';
import { environment } from 'src/environments/environment';

@Component({
  selector: 'app-server-error',
  standalone: true,
  imports: [CommonModule],
  templateUrl: './server-error.page.html',
  styleUrls: ['./server-error.page.scss'],
})
export class ServerErrorPage implements OnInit, OnDestroy {
  isRetrying = false;
  private returnUrl: string | null = null;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private activeController: AbortController | null = null;
  private isChecking = false;
  private isDestroyed = false;

  constructor(
    private router: Router,
    private route: ActivatedRoute
  ) {
    this.returnUrl = this.route.snapshot.queryParamMap.get('returnUrl');
  }

  ngOnInit(): void {
    this.pollTimer = setInterval(() => {
      void this.checkServerAndRecover(false);
    }, 5000);
  }

  ngOnDestroy(): void {
    this.isDestroyed = true;
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    if (this.activeController) {
      this.activeController.abort();
      this.activeController = null;
    }
  }

  goHome(): void {
    void this.checkServerAndRecover(true, '/Home');
  }

  tryAgain(): void {
    void this.checkServerAndRecover(true);
  }

  private getTargetUrl(overrideUrl?: string): string {
    if (overrideUrl) {
      return overrideUrl;
    }
    if (
      this.returnUrl &&
      !this.returnUrl.startsWith('/502') &&
      !this.returnUrl.startsWith('/server-error')
    ) {
      return this.returnUrl;
    }
    return '/Home';
  }

  private async checkServerAndRecover(isManual: boolean, overrideUrl?: string): Promise<void> {
    if (this.isChecking || this.isDestroyed) {
      return;
    }
    this.isChecking = true;
    if (isManual) {
      this.isRetrying = true;
    }

    const controller = new AbortController();
    this.activeController = controller;
    const timeoutId = setTimeout(() => controller.abort(), 3500);

    try {
      const baseUrl = (environment.apiURL || '').trim().replace(/\/+$/, '');
      const checkUrl = `${baseUrl || window.location.origin}/api/health`;

      const response = await fetch(checkUrl, {
        method: 'GET',
        cache: 'no-store',
        signal: controller.signal,
      });

      const isDownStatus = [502, 503, 504].includes(response.status);
      if (!isDownStatus && !this.isDestroyed) {
        const target = this.getTargetUrl(overrideUrl);
        await this.router.navigateByUrl(target);
      }
    } catch {
      // Server is still unreachable or request timed out; stay on 502 page.
    } finally {
      clearTimeout(timeoutId);
      if (this.activeController === controller) {
        this.activeController = null;
      }
      this.isChecking = false;
      if (isManual && !this.isDestroyed) {
        this.isRetrying = false;
      }
    }
  }
}
