/**
 * @OnlyCurrentDoc
 */
/// https://developers.google.com/apps-script/guides/sheets/functions#arguments
function STATISTICALSIGNIFICANCE(data_array, minval, maxval) {
  if ((typeof data_array) == 'number') {
    return "n=1\n(not enough data)";
  }

  if (minval < maxval) {
    var mean = 0;
    var variancep = 0.0;
    var n = 0;
    for (var i=0; i<data_array.length; ++i) {
      for (var k=0; k<data_array[i].length; ++k) {
        // QUESTION: Should we be flattening arrays like this??
        // TODO(from joseph): Later if we decide to output multiple rows/columns we can consider expansion here as recommended by https://developers.google.com/apps-script/guides/sheets/functions#optimization

        if (!isNaN(parseFloat(data_array[i][k]))) {
          mean += parseFloat(data_array[i][k]);
          n += 1;
        } else if (!isNaN(data_array[i][k] - 0)) {
          mean += (data_array[i][k] - 0);
          n += 1;
        }
        // else: SKIP NON-NUMERIC VALUES

      }
    }
    mean = mean / n;

    for (var i=0; i<data_array.length; ++i) {
      for (var k=0; k<data_array[i].length; ++k) {
        var deviation = data_array[i][k] - mean;
        variancep += deviation*deviation;
      }
    }
    variancep = variancep / n;

    if (n <= 0) {
      return "no data";
    } else {
      return "n=" + n + "\n" +
        avg_scores_range(3,
                         {'score_avg': mean,
                          'min_allowed_score': minval,
                          'max_allowed_score': maxval,
                          'score_stdev': Math.sqrt(variancep),
                          'n': n
                         }).displayStr;
    }
  } else {
    return "Please give minval < maxval in STATISTICALSIGNIFICANCE({data}, minval, maxval)";
  }
}

var AddOnlySet = (function () {

        /**
         * @constructor
         */
        return function AddOnlySet() {
          var _asList = [];
          var _added = {};
          var _size = 0;
          var _isAllNumbers = true;
          var _isAllNonNegative = true;

          this.addToSet = function (toAdd) {
            // SKIP BLANK VALUES
            if ((toAdd === "") || (toAdd === null)) {
              return;
            }

            var v = null;
            if (!isNaN(parseFloat(toAdd))) {
              // It's a number! Use the number version.
              v = parseFloat(toAdd);

              if (v < 0) {
                _isAllNonNegative = false;
              }
            } else if (!isNaN(toAdd - 0)) {
              /// https://stackoverflow.com/questions/1303646/check-whether-variable-is-number-or-string-in-javascript
              v = toAdd - 0;

              if (v < 0) {
                _isAllNonNegative = false;
              }
            } else {
              // Keep as a string.
              v = toAdd;

              _isAllNumbers = false;
            }

            if (v in _added) {
              // Do nothing. Already added to set.
              _added[v] += 1;
            } else {
              _asList.push(v);
              _added[v] = 1;
            }

            _size += 1;

            return v;
          };

          this.getAsList = function () {
            return _asList.slice().sort();
          };

          this.sizeUnique = function() {
            return _asList.length;
          };

          this.size = function() {
            return _size;
          };

          this.countOf = function(v) {
            return _added[v] + 0;
          };

          this.hasStrings = function() {
            return !_isAllNumbers;
          };

          this.isAllNonNegativeNumbers = function () {
            return _isAllNumbers && _isAllPositive;
          };
        }
      })();  // End of class AddOnlySet


function RANGEOFCERTAINTY(data_array) {
  if ((typeof data_array) == 'number') {
    return "n=1\n(not enough data)";
  }

  var raw_values = [];
  var value_tracker = new AddOnlySet();

  for (var i=0; i<data_array.length; ++i) {
    for (var k=0; k<data_array[i].length; ++k) {
      raw_values.push(value_tracker.addToSet(data_array[i][k]));
    }
  }

  if (value_tracker.sizeUnique() == 0) {
    return "not enough data";
  } else if (value_tracker.sizeUnique() == 1) {
    var n_success = raw_values.length;
    var label_success = value_tracker.getAsList()[0];
    var str_success = agresti_coull(3, {'n_s': n_success, 'n_f': 0}).displayStr;
    return "" +
      n_success + "×" + label_success
      +
      "\n"
      +
      label_success
      +
      ": "
      +
      str_success
      ;
  } else if (value_tracker.sizeUnique() == 2) {
    var label_success = value_tracker.getAsList()[0];
    var label_failure = value_tracker.getAsList()[1];

    var n_success = value_tracker.countOf(label_success);
    var n_failure = value_tracker.countOf(label_failure);

    var str_success = agresti_coull(3, {'n_s': n_success, 'n_f': n_failure}).displayStr;
    var str_failure = agresti_coull(3, {'n_s': n_failure, 'n_f': n_success}).displayStr;

    return "" +
      n_success + "×" + label_success + " + " + n_failure + "×" + label_failure
      +
      "\n\n"
      +
      label_success
      +
      ": "
      +
      str_success
      +
      "\n"
      +
      label_failure
      +
      ": "
      +
      str_failure
      ;
  } else {
    "You have too many different values. " + JSON.stringify(value_tracker.getAsList()) + " Which do I use as 'Y' and which do I use as 'N'? Please give me data that only has two different values e.g. true or false..."
  }
} // end RANGEOFCERTAINTY



function RANGEOFCERTAINTY_INLINE(x_n, x_d) {
  if (((typeof x_n) == 'number') && ((typeof x_d) == 'number') && (x_n <= x_d)) {
          return agresti_coull(3, {'n_s': x_n, 'n_f': x_d - x_n}).displayStr;
        } else if ((x_n == '') && (x_d == '')) {
          return '∅';
        } else {
          return 'n/a ' + JSON.stringify(x_n) + ' ÷ ' + JSON.stringify(x_d);
        }
}

function RANGEOFCERTAINTYND(numerator, denominator) {
  if (((typeof numerator) == 'number') && ((typeof denominator) == 'number') && (numerator <= denominator)) {
    return agresti_coull(3, {'n_s': numerator, 'n_f': denominator - numerator}).displayStr;
  } else if (Array.isArray(numerator) && Array.isArray(denominator)) {
    if (
    (numerator.length == 1) && (denominator.length == 1) &&
    Array.isArray(numerator[0]) && Array.isArray(denominator[0]) &&
    (numerator[0].length == denominator[0].length)
    ) {
      // Two rows. Let's do our best!
      return [numerator[0].map((x, i) => RANGEOFCERTAINTY_INLINE(x, denominator[0][i]))];
    } else if (
      (numerator.length == denominator.length) &&
      numerator.every((x) => (x.length == 1)) &&
      denominator.every((x) => (x.length == 1))
    ) {
      // Two columns!
      return numerator.map((x_ns, i) => RANGEOFCERTAINTY_INLINE(x_ns[0], denominator[i][0]));
    } else {
      return "[ERROR] usage: RANGEOFCERTAINTYND(numerator, denominator) and not " + JSON.stringify(numerator) + ' ' + JSON.stringify(denominator);
    }
  } else {
    return "[ERROR] usage: RANGEOFCERTAINTYND(numerator, denominator)";
  }
}


function RANGEOFCERTAINTYNPS_PND(promoters, neutrals, detractors) {
    // OKAY! It looks like we have exactly -1, 0, and +1 so let's calculate NPS
    var n = promoters + neutrals + detractors;
    // var mean = (value_tracker.countOf(+1) - value_tracker.countOf(-1)) / n;
    var mean = (promoters - detractors) / n;
    var variancep =
      (
        promoters  * ( 1.0 - mean) * ( 1.0 - mean)
        +
        neutrals   * ( 0.0 - mean) * ( 0.0 - mean)
        +
        detractors * (-1.0 - mean) * (-1.0 - mean)
      )
      /
      n
      ;

    var nps_range_of_certainty = avg_scores_range(3,
                         {'score_avg': mean,
                          'min_allowed_score': -1,
                          'max_allowed_score': +1,
                          'score_stdev': Math.sqrt(variancep),
                          'n': n
                         });

    var   optimisticRounded = ((nps_range_of_certainty.optimistic_score   > 0) ? "+" : "") + (Math.round(nps_range_of_certainty.optimistic_score   * 1000) / 10);
    var conservativeRounded = ((nps_range_of_certainty.conservative_score > 0) ? "+" : "") + (Math.round(nps_range_of_certainty.conservative_score * 1000) / 10);
    return optimisticRounded + "\n⋮\n" + conservativeRounded;
}
/**
 * Return a range of certainty for NPS
 */
function RANGEOFCERTAINTYNPS(datarange) {
  var value_tracker = new AddOnlySet();

  if ((typeof datarange) == 'number') {
    value_tracker.addToSet(datarange);
  } else {

    for (var i=0; i<datarange.length; ++i) {
      for (var k=0; k<datarange[i].length; ++k) {
        value_tracker.addToSet(datarange[i][k]);
      }
    }

  }

  var valuesFound = value_tracker.getAsList();

  // Add the three allowed values as PLACEHOLDER values only
  value_tracker.addToSet(-1);
  value_tracker.addToSet(0);
  value_tracker.addToSet(+1);

  // if ((detectedValues[0] == -1) && (detectedValues[1] == 0) && (detectedValues[2] == +1)) {
  if (value_tracker.getAsList().length == 3) {
    // var n = value_tracker.size() - 3; // -3 to remove the 3 PLACEHOLDER values we added above
    return RANGEOFCERTAINTYNPS_PND(value_tracker.countOf(+1) - 1, value_tracker.countOf(0) - 1, value_tracker.countOf(-1) - 1);
  } else {
    return "ERROR: for NPS please use\npromoter=+1\nneutral=0\ndetractor=-1\nWe found: " + JSON.stringify(valuesFound);
  }
}

function test_nps_() {
  var actual = RANGEOFCERTAINTYNPS([[-1],[-1],[0],[0],[0],[0],[0],[+1],[+1],[+1]]);
  Logger.log(actual);

  var actual_pnd = RANGEOFCERTAINTYNPS_PND(3, 5, 2);
  Logger.log(actual);
}

function test_statisticalsignificance_() {
  var actual = STATISTICALSIGNIFICANCE([[24],[64],[64],[2],[1],[5.3]], 0, 100);
  Logger.log(actual);
}

function test_rangeofcertainty_() {
  var actual = RANGEOFCERTAINTY([[1],[1],[0],[0],[1]]);
  Logger.log(actual);
}

function test_rangeofcertaintynd_() {
  var actual = RANGEOFCERTAINTYND(3.3, 6);
  Logger.log(actual);
}


function _test_RANGEOFCERTAINTYNPS_PND() {
  var simple_result = RANGEOFCERTAINTYNPS_PND(3,0,0);
  Logger.log("Should be a valid range and not the generic -100..+100");
  Logger.log(simple_result);
  Logger.log("END TEST");

  var result = RANGEOFCERTAINTYNPS_PND(28.48,0,3.52);
  Logger.log("Should be a valid range and not the generic -100..+100");
  Logger.log(result);
  Logger.log("END TEST");

  var debug_nps_range_of_certainty = avg_scores_range(3,
                         {'score_avg': 0.78,
                          'min_allowed_score': -1,
                          'max_allowed_score': +1,
                          'score_stdev': 0.62577951388648062709,
                          'n': 32
                         });
  Logger.log(JSON.stringify(debug_nps_range_of_certainty));
  Logger.log("Should be a valid range and not the generic -100..+100");
  Logger.log(debug_nps_range_of_certainty);
  Logger.log("END TEST");
}
