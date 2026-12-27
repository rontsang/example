import { Component, OnInit, HostListener } from '@angular/core';
import { HelloService } from './services/HelloService';
import { DataService } from './data.service';
import { LineChartComponent } from './line-chart/line-chart.component';
import { ChartComponent} from "./chart/chart.component";
import {Subscription} from "rxjs";
import { SharedService } from './services/SharedService';

@Component({
  selector: 'app-root',
  templateUrl: './app.component.html',
  styleUrls: ['./app.component.scss'],
})

export class AppComponent implements OnInit {

  content?: string;
  errorMessage?: string;
  sub?: Subscription;
  currentValue = 50;


  activeMobileView: 'input' | 'output' = 'input';
  currentView: string = 'rl-optimizer';

  private lastPixelRatio = window.devicePixelRatio;

  @HostListener('window:resize', ['$event'])
  onWindowResize() {
    if (window.devicePixelRatio !== this.lastPixelRatio) {
      this.lastPixelRatio = window.devicePixelRatio;
      window.location.reload();
    }
  }

  constructor(
    private helloService: HelloService,
    private sharedService: SharedService
  ) { }

  switchToInputView() {
    this.activeMobileView = 'input';
  }

  openModelComparisons() {
    this.sharedService.setCurrentView('model-comparisons');
    this.activeMobileView = 'output';
  }

  openOptimizerHome() {
    this.sharedService.setCurrentView('rl-optimizer');
  }


  ngOnInit(): void {
    console.log("got here")
    this.sub = this.helloService.getServerMessage().subscribe({
      next: data => {
        this.content = data;
        console.log(data);
      },
      error: err => {
        this.errorMessage = err;
        if (err.error) {
          try {
            const res = JSON.parse(err.error);
            this.content = res.message;
          } catch {
            this.content = `Error with status: ${err.status} - ${err.statusText}`;
          }
        } else {
          this.content = `Error with status: ${err.status}`;
        }
      }
    });

    this.sharedService.currentView$.subscribe(v => {
      this.currentView = v;
    });

    this.sharedService.calculateTriggered$.subscribe(triggered => {
      if (triggered) {
        this.activeMobileView = 'output';
      }
    });
  }



  ngOnDestroy(): void {
    if (this.sub instanceof Subscription) {
      this.sub.unsubscribe();
    }
  }
}
