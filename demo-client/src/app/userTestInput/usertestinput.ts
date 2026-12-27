import {Component, EventEmitter, Input, Output} from '@angular/core';
import { ReactiveFormsModule, FormGroup, FormControl, FormsModule } from '@angular/forms';
import { DataService } from './../data.service';
import {HttpClient} from "@angular/common/http";
import {SharedDataService} from "../services/SharedDataService";
import {SharedService} from "../services/SharedService";
import {Subscription} from "rxjs";
import {ChartData} from "chart.js";
import { CommonModule } from '@angular/common';
import { LocalOptimizerService } from '../services/local-optimizer.service';

@Component({
  selector: 'app-userinput-test',
  templateUrl: './usertestinput.component.html',
  styleUrls: ['./usertestinput.component.css'],
  standalone: true,
  imports: [CommonModule, ReactiveFormsModule, FormsModule]
})

export class Usertestinput {
  userForm = new FormGroup({
    tfsaWithdraw: new FormControl(0),
    rrspWithdraw: new FormControl(0),
    margWithdraw: new FormControl(0),
    tfsaPercent: new FormControl(0),
    rrspPercent: new FormControl(0),
    margPercent: new FormControl(0),
    usePercentages: new FormControl(true),
    tfsaAmount: new FormControl(),
    rrspAmount: new FormControl(),
    income: new FormControl(),
    margAmountPrincipal: new FormControl(),
    margAmountCapitalGain: new FormControl(),
    interestRate: new FormControl(),
    province: new FormControl(),
    startingYear: new FormControl()
  });

  subscription?: Subscription;
  data: ChartData[] = [];

  isInputTFSADisabled = false;
  isInputRRSPDisabled = false;
  isInputMARGDisabled = false;

  stage = 1;

  @Input() startState!: State;
  @Output() notifyParent: EventEmitter<any> = new EventEmitter();

  ngOnInit(): void {
    this.stageOneLogic();
  }

  private stageOneLogic() {
    console.log("starting state: ", this.startState);
    this.subscription = this.sharedDataService.currentInputData$.subscribe((data) => {
      console.log("GOT HERE 2: ", this.data);
      this.userForm.patchValue({
        tfsaAmount: this.startState.tfsaAmount,
        rrspAmount: this.startState.rrspAmount,
        income: this.startState.income,
        margAmountPrincipal: this.startState.margAmountPrincipal,
        margAmountCapitalGain: this.startState.margAmountCapitalGain,
        interestRate: this.startState.interestRate,
        province: this.startState.province,
        startingYear: this.startState.startingYear
      });
      this.data = data as any; // Data received from sibling1
      console.log("User test data received 2: ", this.data);
      console.log("USER TEST FORM: ", this.userForm.value);

      this.disableInputsIfZeroBalance();
    });
  }

  private disableInputsIfZeroBalance() {
    const tfsaWithdraw = this.userForm.get('tfsaWithdraw');
    const rrspWithdraw = this.userForm.get('rrspWithdraw');
    const margWithdraw = this.userForm.get('margWithdraw');
    const tfsaPercent = this.userForm.get('tfsaPercent');
    const rrspPercent = this.userForm.get('rrspPercent');
    const margPercent = this.userForm.get('margPercent');

    if (this.startState.tfsaAmount != null && this.startState.tfsaAmount < 100) {
      this.isInputTFSADisabled = true;
      tfsaWithdraw?.disable();
      tfsaWithdraw?.setValue(0);
      tfsaPercent?.disable();
      tfsaPercent?.setValue(0);
    } else {
      this.isInputTFSADisabled = false;
      tfsaWithdraw?.enable();
      tfsaPercent?.enable();
    }
    if (this.startState.rrspAmount != null && this.startState.rrspAmount < 100) {
      this.isInputRRSPDisabled = true;
      rrspWithdraw?.disable();
      rrspWithdraw?.setValue(0);
      rrspPercent?.disable();
      rrspPercent?.setValue(0);
    } else {
      this.isInputRRSPDisabled = false;
      rrspWithdraw?.enable();
      rrspPercent?.enable();
    }
    const margVal = (this.startState.margAmountPrincipal || 0) + (this.startState.margAmountCapitalGain || 0);
    if (this.startState.margAmountPrincipal != null && this.startState.margAmountCapitalGain != null
      && margVal < 100) {
      this.isInputMARGDisabled = true;
      margWithdraw?.disable();
      margWithdraw?.setValue(0);
      margPercent?.disable();
      margPercent?.setValue(0);
    } else {
      this.isInputMARGDisabled = false;
      margWithdraw?.enable();
      margPercent?.enable();
    }

    // Initialize percentages equally summing to 100
    const active = [];
    if (!this.isInputTFSADisabled) active.push('tfsaPercent');
    if (!this.isInputRRSPDisabled) active.push('rrspPercent');
    if (!this.isInputMARGDisabled) active.push('margPercent');

    if (active.length === 3) {
      this.userForm.get('tfsaPercent')?.setValue(34, { emitEvent: false });
      this.userForm.get('rrspPercent')?.setValue(33, { emitEvent: false });
      this.userForm.get('margPercent')?.setValue(33, { emitEvent: false });
    } else if (active.length === 2) {
      this.userForm.get(active[0])?.setValue(50, { emitEvent: false });
      this.userForm.get(active[1])?.setValue(50, { emitEvent: false });
    } else if (active.length === 1) {
      this.userForm.get(active[0])?.setValue(100, { emitEvent: false });
    }
  }

  get totalPct(): number {
    const tfsaVal = this.isInputTFSADisabled ? 0 : Number(this.userForm.get('tfsaPercent')?.value || 0);
    const rrspVal = this.isInputRRSPDisabled ? 0 : Number(this.userForm.get('rrspPercent')?.value || 0);
    const margVal = this.isInputMARGDisabled ? 0 : Number(this.userForm.get('margPercent')?.value || 0);
    return Math.round(tfsaVal + rrspVal + margVal);
  }

  get activeAccountCount(): number {
    let count = 0;
    if (!this.isInputTFSADisabled) count++;
    if (!this.isInputRRSPDisabled) count++;
    if (!this.isInputMARGDisabled) count++;
    return count;
  }

  adjustPercentages(changedField: string, newValue: number) {
    newValue = Math.max(0, Math.min(100, Math.round(newValue)));

    const active: string[] = [];
    if (!this.isInputTFSADisabled) active.push('tfsaPercent');
    if (!this.isInputRRSPDisabled) active.push('rrspPercent');
    if (!this.isInputMARGDisabled) active.push('margPercent');

    if (active.length <= 1) {
      if (active.length === 1) {
        this.userForm.get(active[0])?.setValue(100, { emitEvent: false });
      }
      return;
    }

    this.userForm.get(changedField)?.setValue(newValue, { emitEvent: false });

    const targetOtherSum = 100 - newValue;
    const otherFields = active.filter(f => f !== changedField);

    if (otherFields.length === 1) {
      this.userForm.get(otherFields[0])?.setValue(targetOtherSum, { emitEvent: false });
    } else if (otherFields.length === 2) {
      const val1 = Number(this.userForm.get(otherFields[0])?.value || 0);
      const val2 = Number(this.userForm.get(otherFields[1])?.value || 0);
      const sum = val1 + val2;

      if (sum === 0) {
        const half = Math.floor(targetOtherSum / 2);
        this.userForm.get(otherFields[0])?.setValue(half, { emitEvent: false });
        this.userForm.get(otherFields[1])?.setValue(targetOtherSum - half, { emitEvent: false });
      } else {
        const share1 = Math.round((val1 / sum) * targetOtherSum);
        const share2 = targetOtherSum - share1;
        this.userForm.get(otherFields[0])?.setValue(share1, { emitEvent: false });
        this.userForm.get(otherFields[1])?.setValue(share2, { emitEvent: false });
      }
    }
  }

  onPercentSliderChange(field: string, event: Event) {
    const input = event.target as HTMLInputElement;
    const val = Number(input.value) || 0;
    this.adjustPercentages(field, val);
  }

  onPercentTextChange(field: string, event: Event) {
    const input = event.target as HTMLInputElement;
    const val = Number(input.value) || 0;
    this.adjustPercentages(field, val);
  }

  constructor(
    private dataService: DataService,
    private http: HttpClient,
    private sharedDataService: SharedDataService,
    private sharedService: SharedService,
    private localOptimizer: LocalOptimizerService
  ) {}

  isSubmitted = false;
  endingState: State = {
    income: 0,
    interestRate: 0,
    margAmountCapitalGain: 0,
    margAmountPrincipal: 0,
    province: null,
    tfsaAmount: 0,
    rrspAmount: 0,
    startingYear: 0
  };

  onSubmit() {
    this.sendForm();
    this.sharedService.notifyCalculateTriggered();
  }

  sendEndStateToParent(endingState: State) {
    this.notifyParent.emit(endingState);
  }

  sendForm() {
    this.isSubmitted = true;
    console.log('submitted!');
    console.log(this.userForm.value);

    // Save percentages on startState so the parent can display them for this completed phase
    const tfsaPct = this.isInputTFSADisabled ? 0 : Number(this.userForm.get('tfsaPercent')?.value || 0);
    const rrspPct = this.isInputRRSPDisabled ? 0 : Number(this.userForm.get('rrspPercent')?.value || 0);
    const margPct = this.isInputMARGDisabled ? 0 : Number(this.userForm.get('margPercent')?.value || 0);

    this.startState.tfsaPercent = tfsaPct;
    this.startState.rrspPercent = rrspPct;
    this.startState.margPercent = margPct;

    const initialInput = this.data as any;

    const payload = {
      ...this.userForm.getRawValue(),
      amountPerYear: initialInput ? initialInput.amountPerYear : 0,
      dividendYield: initialInput ? initialInput.dividendYield : 0,
      inflationRate: initialInput ? initialInput.inflationRate : 0,
      interestRate: Number(this.userForm.get('interestRate')?.value) / 100
    };

    const data = this.localOptimizer.computeBurndownSimulation(payload);
    if (data) {
      console.log("returned data: ");
      console.log(data);
      this.sharedDataService.updateChartData2(data, this.stage);
      this.stage++;

      const endState = data[data.length - 1];
      console.log("End state: ", endState);

      this.endingState = {
        tfsaAmount: 0,
        rrspAmount: 0,
        margAmountPrincipal: 0,
        margAmountCapitalGain: 0,
        income: endState.accountState.income,
        interestRate: endState.accountState.interestRate * 100,
        province: endState.accountState.province,
        startingYear: endState.year
      };

      endState.accountState.accounts.forEach((account: Account) => {
        switch (account.accountName) {
          case "TFSA":
            this.endingState.tfsaAmount = account.principalAmount;
            break;
          case "RRSP":
            this.endingState.rrspAmount = account.principalAmount;
            break;
          case "MARG":
            this.endingState.margAmountPrincipal = account.totalValue ?? (account.principalAmount + (account.capitalGainAmount ?? 0));
            this.endingState.margAmountCapitalGain = account.capitalGainAmount ?? 0;
            break;
        }
      });
      this.sendEndStateToParent(this.endingState);
    } else {
      console.warn('Local optimizer simulation returned null/empty result.');
      this.sharedDataService.updateChartData2(null as any, this.stage);
    }
  }
}

interface State {
  tfsaAmount?: number;
  rrspAmount?: number;
  income?: number;
  margAmountPrincipal?: number;
  margAmountCapitalGain?: number;
  interestRate?: number;
  province?: string | null;
  startingYear?: number;
  endingYear?: number;
  tfsaPercent?: number;
  rrspPercent?: number;
  margPercent?: number;
}

interface Account {
  accountName: string;
  type: string;
  principalAmount: number;
  capitalGainAmount?: number;
  totalValue?: number;
}
