interface AvgScoresObservations { score_avg : number; min_allowed_score : number; max_allowed_score : number; score_stdev : number; n : number }
interface AvgScoresResult {conservative_score : number; optimistic_score : number; nominal_score : number; displayStr : String; rangeStr : String; confidence_pct : number}


// How accurate do we want our results to be?
function formatPctAccuracy_(accuracyDigits : number) : number {
  return Math.pow(10.0 , (-accuracyDigits)) / 4.0 ; // a.k.a. 0.25% if accuracyDigits is 2 we will be able to round to integer percentage
}

// Since formatPctAccuracy is accurate to 0.25%, we can be comfortable that rounding to two decimal places (integer percentage) is okay here.
// If you want more digits, make formatPctAccuracy smaller too.
function formatAsStr_(spec : {accuracyDigits : number, countDecimalsVs : number}, pct : number) : string {
  return "" + (( Math.round (Math.pow(10 , spec.accuracyDigits) * pct / (spec.countDecimalsVs))) * (spec.countDecimalsVs) / Math.pow(10.0 , (spec.accuracyDigits)))
}

function cosmetic_normcdfinv_( quantile : number) : number {
  if (quantile == 0.5) {
    return 0.0;
  } else if (quantile < 0.5) {
    return (cosmetic_normcdfinv_(1.0 - quantile)) * (-1.0);
  } else {
    return Math.sqrt ((Math.log (1.0 - (quantile * 2.0 - 1.0) * (quantile * 2.0 - 1.0))) * (-8.0) / 5.0);
  }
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



function clt_range_improve_guess_(n: {reference_val: number, real_sigma : number}, guess_interval_width : number) : {fitScore: number, confidence : number, conservativeResult : number, optimisticResult : number, proposedPlusMinus : number} {
  const  interval_upper = 0.0 + guess_interval_width;
  const  interval_lower = 0.0 - guess_interval_width;
  const  confidence_pct = (scipy_stats_norm_cdf_(interval_upper)) - (scipy_stats_norm_cdf_(interval_lower));

  const  plus_minus = guess_interval_width;
  const  interval_max_err = plus_minus;
  const  fit_score = 1.0 - confidence_pct - interval_max_err * n.real_sigma / n.reference_val;

  const  d_confidence_pct = (scipy_stats_norm_pdf_(interval_upper)) + (scipy_stats_norm_pdf_(interval_lower));

  const  d_fit_score = 0.0 - d_confidence_pct - 1.0 * n.real_sigma / n.reference_val;

  const  proposed_adjustment = 0.0 - (fit_score / d_fit_score);

  return {
      fitScore : fit_score
    , confidence : confidence_pct
    , conservativeResult : interval_lower * n.real_sigma
    , optimisticResult   : interval_upper * n.real_sigma
    , proposedPlusMinus : guess_interval_width + proposed_adjustment
    }
    ;
}

function defaultGuess_(n : {reference_val: number, real_sigma : number}) : number {
//return 1.9549788423 *         ( (Basics.logBase 2.402091075 (1.0 +         (((n.reference_val / n.real_sigma) / 31.6227766017 ) ^ 1.29145762) )                        ) ^ (0.2846793113) )
  return 1.9549788423 * Math.pow( (                   Math.log(1.0 + Math.pow(((n.reference_val / n.real_sigma) / 31.6227766017 ) , 1.29145762) ) / Math.log(2.402091075)) , (0.2846793113) )
}

function clt_range_guess_until_(n : {reference_val: number, real_sigma : number}, bestGuessPlusMinus : number, accuracy : number) : {conservative : number, optimistic : number, confidence : number} {
  const improvedGuess : {fitScore: number, confidence : number, conservativeResult : number, optimisticResult : number, proposedPlusMinus : number}
    = clt_range_improve_guess_(n, bestGuessPlusMinus);

    if ((Math.abs(improvedGuess.fitScore)) < accuracy) {
      return { conservative : improvedGuess.conservativeResult
             , optimistic : improvedGuess.optimisticResult
             , confidence : improvedGuess.confidence
             };
    } else {
      return (clt_range_guess_until_(n, improvedGuess.proposedPlusMinus, accuracy));
    }

}

function avg_scores_range (accuracyDigits : number, n : AvgScoresObservations) : AvgScoresResult {
  const n_max : number = (n.n) * (n.score_avg - n.min_allowed_score) / (n.max_allowed_score - n.min_allowed_score);
  const n_min : number = (n.n) * (n.max_allowed_score - n.score_avg) / (n.max_allowed_score - n.min_allowed_score);

  const max_possible_data_stdev : number = Math.sqrt(
            (
              (n_max * (n.max_allowed_score - n.score_avg) * (n.max_allowed_score - n.score_avg))
              +
              (n_min * (n.score_avg - n.min_allowed_score) * (n.score_avg - n.min_allowed_score))
            )
            / (n.n)
  );

  // This whole thing is just to calculate if (n.score_stdev <= max_possible_data_stdev) ... but accounting for floating point precision errors and zeroes and whatnot
  const b_legalData : boolean = (n.n > 0) && (n.min_allowed_score <= n.score_avg) && (n.score_avg <= n.max_allowed_score) && (n.min_allowed_score < n.max_allowed_score) && (0.0 <= n.score_stdev);
  const stdev_legalTest : number = (n.score_stdev == max_possible_data_stdev) ? 0.0 : ((n.score_stdev - max_possible_data_stdev) / max_possible_data_stdev);
  const b_legalStdev : boolean = (stdev_legalTest <= 2.220446e-16);  // Allow one mantissa bit of error, see unit test in the statistical_significance.gs unit test suite
  // var b_legalStdev = n.score_stdev <= max_possible_data_stdev;
  if (b_legalData && b_legalStdev) {
    // MAIN
    const n_count_laplace_smoothing : number = (n.n) + 1.0;
    const mean_val_laplace_smoothing : number =
        ((n.n) * n.score_avg + 1.0 * (n.max_allowed_score + n.min_allowed_score) / 2.0)
          /
	  (n_count_laplace_smoothing)
	  ;

    let var_raw : number = n.score_stdev * n.score_stdev;
    if (max_possible_data_stdev < n.score_stdev) {
      var_raw = max_possible_data_stdev * max_possible_data_stdev;
    }

    const stdev_laplace_smoothing : number = Math.sqrt(
            (
              ((n.n) * var_raw)
              +

              // Apply Laplace Smoothing by adding a continuous uniform distribution
              (1.0 * (n.max_allowed_score - n.min_allowed_score) * (n.max_allowed_score - n.min_allowed_score) / 12.0)
              // Even though the most common usage is NPS, the Central Limit Theorem biases heavy-tailed for small datasets like this (since the true distribution has a fixed domain)
              // Adding a continuous uniform skews our result more narrow than the calculation below would, which may help compensate slightly for CLT during small datasets. The difference is only a few percent in practice.


              // TODO(from joseph): Use the above when it's NOT an NPS calculation. Use the below when it IS an NPS calculation. Update mean_val_laplace_smoothing accordingly when calculating n.score_stdev, as well.
              /*
              // Apply Laplace Smoothing by assuming 1/3rd mass at "Promoter", 1/3rd mass at "Neutral" and 1/3rd mass at "Detractor"
              (1.0 / 3.0) * ( 1.0 - mean_val_laplace_smoothing) * ( 1.0 - mean_val_laplace_smoothing)
              +
              (1.0 / 3.0) * ( 0.0 - mean_val_laplace_smoothing) * ( 0.0 - mean_val_laplace_smoothing)
              +
              (1.0 / 3.0) * (-1.0 - mean_val_laplace_smoothing) * (-1.0 - mean_val_laplace_smoothing)
              */
              // Variance is sum[ (x - \mu)^2 ], and x = +1 "Promoter" , 0 "Neutral" ,  -1 "Detractor"
            )
            /
            (n_count_laplace_smoothing - 1)
        )
        ;

    const fullrange : number = n.max_allowed_score - n.min_allowed_score;

    let result : {conservative : number, optimistic : number, confidence : number};
    if ((fullrange > 0.0) && (stdev_laplace_smoothing > 0.0) && (n_count_laplace_smoothing > 0.0)) {
       const initImpl = {reference_val : fullrange, real_sigma : stdev_laplace_smoothing / Math.sqrt(n_count_laplace_smoothing)};
       result = clt_range_guess_until_(initImpl, defaultGuess_(initImpl), formatPctAccuracy_(accuracyDigits));
    } else {
       result = {conservative : n.min_allowed_score, optimistic : n.max_allowed_score, confidence : 0.0};
    }


    const result_scores : {conservativeScore : number, optimisticScore : number, confidencePct : number} =
          {
            conservativeScore : (Math.min(n.score_avg, (Math.max (n.min_allowed_score, (result.conservative + mean_val_laplace_smoothing)))))
            ,
            optimisticScore : (Math.max(n.score_avg, (Math.min (n.max_allowed_score, (result.optimistic + mean_val_laplace_smoothing)))))
            ,
            confidencePct : result.confidence
	  }
	  ;

    const conservativeScoreStr : string = formatAsStr_( {accuracyDigits : accuracyDigits, countDecimalsVs : fullrange},result_scores.conservativeScore) ;
    const optimisticScoreStr   : string = formatAsStr_( {accuracyDigits : accuracyDigits, countDecimalsVs : fullrange},result_scores.optimisticScore) ;

    const pdfquantile : number = 0.5 + (1 - result.confidence);
    const zScore : number = cosmetic_normcdfinv_(Math.min(1.0,pdfquantile))

    const impliedSigma : number = (result.optimistic - result.conservative) / 2 / zScore;
    const impliedVariance : number = impliedSigma * impliedSigma + stdev_laplace_smoothing * stdev_laplace_smoothing;

    const displayStr : string =
          formatAsStr_({accuracyDigits : accuracyDigits, countDecimalsVs : fullrange}, n.score_avg) +
          "±" +
          (
            formatAsStr_(
              {accuracyDigits : accuracyDigits, countDecimalsVs : fullrange}
	      ,
              Math.min(
                ( (n.max_allowed_score - n.min_allowed_score))
                ,
                ((Math.sqrt (impliedVariance)) * zScore)
              )
	      )
          ) +
	  "\n(" +
          formatAsStr_({accuracyDigits : accuracyDigits, countDecimalsVs : 100},(result_scores.confidencePct * 100)) +
	  "% certain)"
	  ;

    return {
          conservative_score : result_scores.conservativeScore
        , optimistic_score : result_scores.optimisticScore
        , nominal_score : n.score_avg
        , confidence_pct : result_scores.confidencePct
        , displayStr : displayStr
	, rangeStr :
          (formatAsStr_({accuracyDigits : accuracyDigits, countDecimalsVs : fullrange}, result_scores.conservativeScore))
          + " ↔ " +
          (formatAsStr_({accuracyDigits : accuracyDigits, countDecimalsVs : fullrange}, result_scores.optimisticScore))
        }
        ;

  } else {
    return {
      conservative_score : Math.min(n.min_allowed_score, n.max_allowed_score)
    , optimistic_score : Math.max(n.min_allowed_score, n.max_allowed_score)
    , nominal_score : Math.max(n.min_allowed_score, (Math.min(n.max_allowed_score, n.score_avg)))
    , confidence_pct : 0.0
    , displayStr : "N/A"
    , rangeStr : "n/a"
    };
  }
}


