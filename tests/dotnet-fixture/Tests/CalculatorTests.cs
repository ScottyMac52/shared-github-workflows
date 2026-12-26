using Xunit;
using DotnetFixture;
namespace DotnetFixture.Tests;
public class CalculatorTests
{
    [Theory]
    [InlineData(3, 3)]
    [InlineData(-3, 3)]
    [InlineData(0, 0)]
    public void Magnitude_handles_both_branches(int value, int expected) =>
        Assert.Equal(expected, Calculator.Magnitude(value));
}
