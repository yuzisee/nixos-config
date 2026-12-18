interface BinomialObservations {n_s : number; n_f : number;}

// How accurate do we want our results to be?
function formatPctAccuracy_(accuracyDigits : number) : number {
  return Math.pow(10.0 , (-accuracyDigits)) / 4.0 ; // a.k.a. 0.25% if accuracyDigits is 2 we will be able to round to integer percentage
}

// Since formatPctAccuracy is accurate to 0.25%, we can be comfortable that rounding to two decimal places (integer percentage) is okay here.
// If you want more digits, make formatPctAccuracy smaller too.
function formatPctAsStr_(accuracyDigits : number, pct : number) : string {
  return "" +
    Math.min(100.0, 
      Math.max(0.0, 
        (Math.round(Math.pow(10 , accuracyDigits) * pct)) / Math.pow(10.0 , (accuracyDigits - 2))
      )
    )
  ;
}


function scipy_stats_norm_pdf_(x : number) : number {
  return (Math.exp (-0.5 * x * x)) / (Math.sqrt (2.0 * Math.PI));
}

function scipy_stats_norm_cdf_(x : number) : number {
  const t = 1.0 / (1.0 + 0.33267 * x);
  const a1 = 0.4361836;
  const a2 = -0.1201676;
  const a3 = 0.937298;

  if (x < 0) {
    return 1.0 - (scipy_stats_norm_cdf_(-x));
  } else {
    return 1.0 - (scipy_stats_norm_pdf_(x)) * t * (a1 + t * (a2 + t * a3));
  }
}


function agresti_coull_improve_guess_( n: {n_s : number, n_f : number}, z: number) : {fitScore: number, confidence : number, conservativeSuccessPct : number, optimisticSuccessPct : number, proposedZ : number} {

  const  confidence_pct = 1.0 - (2.0 * ( scipy_stats_norm_cdf_ (-z)));

  const  n_s_hat = n.n_s + z*z/2;
  const  n_f_hat = n.n_f + z*z/2;
  const  n_hat = n_s_hat + n_f_hat;
  const  plus_minus = z * Math.sqrt(n_s_hat * n_f_hat / n_hat / n_hat / n_hat);
  const  fit_score = 1.0 - confidence_pct - plus_minus;
  const  d_log_interval_width = 1.0 / z + 0.5 * z / n_s_hat + 0.5 * z / n_f_hat - 3.0 * z / n_hat;
  const  d_plus_minus = plus_minus * d_log_interval_width;
  const  d_confidence_pct = 2.0 * scipy_stats_norm_pdf_(-z);
  const  d_fit_score = -d_confidence_pct - d_plus_minus;
  const  proposed_z_adjustment = -fit_score / d_fit_score;
  const  proposed_z = z + proposed_z_adjustment;

  const  conservativeSuccessPct = (n_s_hat / n_hat) - plus_minus;
  const  optimisticSuccessPct   = (n_s_hat / n_hat) + plus_minus;

  return {
    fitScore : 1.0 - confidence_pct - plus_minus
    , confidence : confidence_pct
    , conservativeSuccessPct : (n_s_hat / n_hat) - plus_minus
    , optimisticSuccessPct   : (n_s_hat / n_hat) + plus_minus
    , proposedZ : proposed_z
    }
  ;
}

function acDefaultGuess_() : number {
  return 1.42205877113;
}

function agresti_coull_guess_until_(n : BinomialObservations, bestGuessZ : number, accuracy : number) : {conservativeSuccessPct : number, optimisticSuccessPct : number} {
  const improvedGuess : {fitScore: number, confidence : number, conservativeSuccessPct : number, optimisticSuccessPct : number, proposedZ : number} =
    agresti_coull_improve_guess_({n_s : n.n_s, n_f : n.n_f}, bestGuessZ);

    if (Math.abs( improvedGuess.fitScore) < accuracy) {
      return {
        conservativeSuccessPct : improvedGuess.conservativeSuccessPct
	,
	optimisticSuccessPct : improvedGuess.optimisticSuccessPct
	};
    } else {
       return agresti_coull_guess_until_(n, improvedGuess.proposedZ, accuracy);
    }

}

function agresti_coull(accuracyDigits: number, n : BinomialObservations) : {conservativeSuccessPct : number, optimisticSuccessPct : number, nominalSuccessPct : number, displayStr : string} {
  const  result : {conservativeSuccessPct : number, optimisticSuccessPct : number} =
      agresti_coull_guess_until_(n, acDefaultGuess_(), formatPctAccuracy_(accuracyDigits));

  const  conservativeSuccessPctStr : string = formatPctAsStr_(accuracyDigits,result.conservativeSuccessPct);
  const  optimisticSuccessPctStr   : string = formatPctAsStr_(accuracyDigits,result.optimisticSuccessPct);

  let displayStr : string;
  if( (n.n_s + n.n_f) == 1 ) {
    displayStr =  "__";
  } else if (conservativeSuccessPctStr == optimisticSuccessPctStr) {
    displayStr = optimisticSuccessPctStr + "%";
  } else {
    displayStr =  conservativeSuccessPctStr + "% .. " + optimisticSuccessPctStr + "%";
  }

  return { conservativeSuccessPct : result.conservativeSuccessPct
    , optimisticSuccessPct : result.optimisticSuccessPct
    , nominalSuccessPct : (n.n_s) / ((n.n_s + n.n_f))
    , displayStr : displayStr };

}


