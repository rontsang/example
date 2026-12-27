import {Directive, HostListener, ElementRef, Self, AfterViewInit, SimpleChanges, Input} from '@angular/core';
import { NgControl } from '@angular/forms';

@Directive({
  selector: '[appCurrencyFormat]',
  exportAs: 'appCurrencyFormat'  // Add this line
})
export class CurrencyFormatDirective implements AfterViewInit{
  constructor(@Self() private ngControl: NgControl, private el: ElementRef) {}

  @HostListener('input', ['$event.target.value'])
  onInput(value: string): void {
    const sanitizedStr = value.replace(/[^\d.-]/g, '');
    const numericValue = parseFloat(sanitizedStr);
    this.ngControl.control?.setValue(isNaN(numericValue) ? 0 : numericValue);
    this.el.nativeElement.value = sanitizedStr;
  }

  private parseValue(value: string): number {
    return Number(value.replace(/[^0-9.-]/g, '')); // Remove non-numeric characters
  }

  private formatCurrency(value: number): string {
    return new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency: 'USD',
      minimumFractionDigits: 0,
      maximumFractionDigits: 0
    }).format(value);
  }

  public formatAndSetValue(value: number): void {
    console.log("formatAndSetValue: ", value);
    const formattedValue = this.formatCurrency(value);
    this.el.nativeElement.value = formattedValue;
    console.log(`Formatted value: ${formattedValue}`);
    // Update the form control's value without emitting an event to avoid an infinite loop
    this.ngControl.control?.setValue(value, { emitEvent: false });
  }

  @HostListener('blur')
  onBlur(): void {
    const numericValue = this.parseValue(this.el.nativeElement.value);
    this.ngControl.control?.setValue(numericValue);
    this.el.nativeElement.value = this.formatCurrency(numericValue);
  }

  @HostListener('focus')
  onFocus(): void {
    const numericValue = this.parseValue(this.el.nativeElement.value);
    this.el.nativeElement.value = isNaN(numericValue) ? '' : numericValue.toString();
  }

  ngAfterViewInit(): void {
    this.ngControl.control?.valueChanges.subscribe(value => {
      const numericValue = this.parseValue(value != null ? String(value) : '');
      const formattedValue = this.formatCurrency(numericValue);
      if (this.el.nativeElement.value !== formattedValue && document.activeElement !== this.el.nativeElement) {
        this.el.nativeElement.value = formattedValue;
      }
    });
    const initialValue = this.ngControl.control?.value;
    if (initialValue != null) {
      this.el.nativeElement.value = this.formatCurrency(this.parseValue(String(initialValue)));
    }
  }
}
