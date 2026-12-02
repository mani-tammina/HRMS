import { Component } from '@angular/core';
import { CommonModule } from '@angular/common';
import { Router, ActivatedRoute } from '@angular/router';

@Component({
  selector: 'app-server-error',
  standalone: true,
  imports: [CommonModule],
  templateUrl: './server-error.page.html',
  styleUrls: ['./server-error.page.scss'],
})
export class ServerErrorPage {
  isRetrying = false;
  private returnUrl: string | null = null;

  constructor(
    private router: Router,
    private route: ActivatedRoute
  ) {
    this.returnUrl = this.route.snapshot.queryParamMap.get('returnUrl');
  }

  goHome(): void {
    this.router.navigate(['/Home']);
  }

  tryAgain(): void {
    this.isRetrying = true;
    if (this.returnUrl && !this.returnUrl.startsWith('/502') && !this.returnUrl.startsWith('/server-error')) {
      this.router.navigateByUrl(this.returnUrl).finally(() => {
        this.isRetrying = false;
      });
      return;
    }
    window.location.reload();
  }
}
