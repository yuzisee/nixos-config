

function formatPctAccuracy( accuracyDigits : number) : number {
  return Math.pow(10.0 , (-accuracyDigits)) / 4.0 ; // a.k.a. 0.25% if accuracyDigits is 2 we will be able to round to integer percentage
}

// Since formatPctAccuracy is accurate to 0.25%, we can be comfortable that rounding to two decimal places (integer percentage) is okay here.
// If you want more digits, make formatPctAccuracy smaller too.
function formatAsStr( accuracyDigits : number, pct : number, n: number) {
  return "" + Math.max(0.0, ((Math.round ((10 ^ accuracyDigits) * pct / (n))) * (n) / Math.pow(10.0 , (accuracyDigits))));
}


function poisson_range_guess_until(n: {n: number}, bestGuessPlusMinus : number, accuracy : number) : {conservative : number, optimistic : number} {
  if (n.n == 0) {
    return {conservative : 0.0, optimistic : 0.0};
  }
}


function defaultGuess(n : {n : number}) {
  return Math.pow(n.n, 0.582);
}

function poisson_range(accuracyDigits : number, n : {n: number}) : {conservative : number, optimistic : number, displayStr : string} {
var result : {conservative : number, optimistic : number} =
  poisson_range_guess_until(n, defaultGuess(n), formatPctAccuracy(accuracyDigits));

  var conservativeSuccessStr : string = formatAsStr(accuracyDigits,result.conservative,n.n);
  var optimisticSuccessStr   : string = formatAsStr(accuracyDigits,result.optimistic  ,n.n);

  var displayStr : string;
  if ((n.n) == 0) {
    displayStr =   "__";
  } else if (conservativeSuccessStr == optimisticSuccessStr) {
    displayStr = optimisticSuccessStr;
  } else {
    displayStr = conservativeSuccessStr + " ↔ " + optimisticSuccessStr;
  }

  return {
      conservative : result.conservative
    , optimistic : result.optimistic
    , displayStr : displayStr
    }
    ;
}

